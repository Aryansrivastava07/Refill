import { createECDH, createHash, ECDH } from 'node:crypto';
import webpush from 'web-push';
import { z } from 'zod';
import { env } from '../config/env.js';
import { prisma } from './prisma.js';
import { decryptSecret } from './crypto.js';
import { currentRecommendations, eligibleQueueItems, morningSelection, queueOrder } from './morningQueue.js';
import { candidateForRank } from './queue.js';

export function vapidConfig(config = env) {
  const { VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: privateKey, VAPID_SUBJECT: subject } = config;
  if (!publicKey || !privateKey || !/^(https:\/\/|mailto:)\S+$/i.test(subject)) return null;
  try {
    const signer = createECDH('prime256v1');
    signer.setPrivateKey(Buffer.from(privateKey, 'base64url'));
    if (signer.getPublicKey().toString('base64url') !== publicKey) return null;
    return { publicKey, privateKey, subject };
  } catch { return null; }
}

// Only send to known push services. Never make an outbound request to an arbitrary URL.
export const subscriptionSchema = z.object({
  endpoint: z.string().max(4096).regex(/^https:\/\/(?:fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|web\.push\.apple\.com)\/[A-Za-z0-9_./:~%-]+$/),
  expirationTime: z.number().nullable().optional(),
  keys: z.object({
    auth: z.string().regex(/^[A-Za-z0-9_-]{22}$/),
    p256dh: z.string().regex(/^[A-Za-z0-9_-]{87}$/).refine(value => {
      try {
        ECDH.convertKey(Buffer.from(value, 'base64url'), 'prime256v1');
        return true;
      } catch { return false; }
    }),
  }),
});

export const deviceHash = (endpoint: string) => createHash('sha256').update(endpoint).digest('hex');

export async function pushDigests(now = new Date(), send = webpush.sendNotification, vapidDetails = vapidConfig()) {
  const stats = { processed: 0, created: 0, failures: 0 };
  if (!vapidDetails) return stats;
  const ist = new Date(now.getTime() + 19800000).toISOString();
  const day = ist.slice(0, 10);
  const due = { digestEnabled: true, digestTimeIst: { lte: ist.slice(11, 16) } };
  const unclaimed = { OR: [{ lastDigestDay: null }, { lastDigestDay: { lt: day } }] };
  await prisma.pushDevice.deleteMany({ where: { session: { expiresAt: { lte: now } } } });
  const users = await prisma.user.findMany({
    where: { ...due, sessions: { some: { pushDevices: { some: unclaimed } } } },
    select: { id: true, profile: true, sessions: {
      where: { expiresAt: { gt: now } },
      select: { pushDevices: { where: unclaimed } },
    } },
  });

  for (const user of users) {
    const queued = await prisma.queueItem.findMany({
      where: eligibleQueueItems(user.id, now), orderBy: queueOrder,
      select: { jobLead: true, matchScore: true, matchReason: true },
    });
    const matches = currentRecommendations(queued, candidateForRank(user.profile), now);
    if (!morningSelection(matches).length) continue;

    for (const device of user.sessions.flatMap(s => s.pushDevices)) {
      const { endpointHash, sessionHash, updatedAt } = device;
      const claim = await prisma.pushDevice.updateMany({
        where: { endpointHash, sessionHash, updatedAt, ...unclaimed,
          session: { userId: user.id, expiresAt: { gt: now }, user: due } },
        data: { lastDigestDay: day },
      });
      if (!claim.count) continue;
      stats.processed++;
      try {
        const subscription = subscriptionSchema.parse(JSON.parse(decryptSecret(device.subscriptionEnc)));
        await send(subscription, JSON.stringify({ type: 'morning' }), {
          vapidDetails, TTL: 3600, timeout: 10000, topic: 'refill-morning',
        });
        stats.created++;
      } catch (error) {
        const status = (error as { statusCode?: number })?.statusCode;
        const where = { endpointHash, sessionHash, subscriptionEnc: device.subscriptionEnc, lastDigestDay: day };
        if (status === 404 || status === 410) {
          await prisma.pushDevice.deleteMany({ where });
        } else {
          stats.failures++;
          // Explicit rejections may retry. Keep the claim after ambiguous network timeouts.
          if (status === 429 || (status && status >= 500)) {
            await prisma.pushDevice.updateMany({ where, data: { lastDigestDay: null } });
          }
        }
      }
    }
  }
  return stats;
}

export async function pushFollowUps(now: Date, send = webpush.sendNotification, vapidDetails = vapidConfig()) {
  if (!vapidDetails) return;
  const ist = new Date(now.getTime() + 19800000).toISOString();
  const day = ist.slice(0, 10);
  if (ist.slice(11, 16) < '09:00') return;
  const due = { reminders: true, OR: [{ lastReminderDay: null }, { lastReminderDay: { lt: day } }] };
  const plans = await prisma.careerPlan.findMany({ where: due });
  for (const plan of plans) {
    const userId = plan.userId;
    const item = await prisma.queueItem.findFirst({ where: {
      userId, status: 'APPLIED', historyHidden: false, outcome: null,
      appliedAt: { lte: new Date(now.getTime() - plan.followUpDays * 86400000) },
    }, select: { id: true } });
    if (!item) continue;
    const devices = await prisma.pushDevice.findMany({ where: { session: { userId, expiresAt: { gt: now } } } });
    if (!devices.length) continue;
    const claim = await prisma.careerPlan.updateMany({ where: { userId, ...due }, data: { lastReminderDay: day } });
    if (!claim.count) continue;
    const attempts = await Promise.allSettled(devices.map(async device => {
      const sub = subscriptionSchema.parse(JSON.parse(decryptSecret(device.subscriptionEnc)));
      await send(sub, JSON.stringify({ type: 'followup' }), { vapidDetails, TTL: 7200, timeout: 10000, topic: 'refill-followup' });
    }));
    if (attempts.every(result => result.status === 'rejected')) {
      await prisma.careerPlan.updateMany({ where: { userId, lastReminderDay: day }, data: { lastReminderDay: null } });
    }
  }
}
