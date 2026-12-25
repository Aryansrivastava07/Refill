import webpush from 'web-push';
import { prisma } from './prisma.js';
import { encryptSecret, decryptSecret } from './crypto.js';
import { subscriptionSchema, vapidConfig } from './push.js';
import { syncFreshJobs } from './freshJobs.js';

// Keep the optional per-device checkpoint alongside the encrypted subscription.
// Existing subscriptions without a checkpoint remain digest-only.
function unpack(value: string) {
  const raw = JSON.parse(decryptSecret(value));
  return { subscription: subscriptionSchema.parse(raw), since: typeof raw.matchSince === 'number' ? raw.matchSince : null };
}

export function alertsEnabled(value: string) {
  return unpack(value).since !== null;
}

export function withAlerts(value: string, matchSince: number | null) {
  return encryptSecret(JSON.stringify({ ...unpack(value).subscription, matchSince })).encrypted;
}

export async function matchAlerts(userId?: string, now = new Date(), send = webpush.sendNotification, vapidDetails = vapidConfig()) {
  const stats = { sent: 0, failed: 0 };
  if (!vapidDetails) return stats;
  const devices = await prisma.pushDevice.findMany({
    where: { session: { userId, expiresAt: { gt: now } } }, include: { session: { select: { userId: true } } },
  });
  for (const device of devices) {
    try {
      const { subscription, since } = unpack(device.subscriptionEnc);
      if (since === null || since >= now.getTime()) continue;
      const count = await syncFreshJobs(device.session.userId, new Date(Math.max(since, now.getTime() - 86400000)), now);
      const next = withAlerts(device.subscriptionEnc, now.getTime());
      const where = { endpointHash: device.endpointHash, sessionHash: device.sessionHash };
      const claim = await prisma.pushDevice.updateMany({
        where: { ...where, subscriptionEnc: device.subscriptionEnc, session: { expiresAt: { gt: new Date() } } },
        data: { subscriptionEnc: next },
      });
      if (!claim.count || !count) continue;
      try {
        await send(subscription, JSON.stringify({ type: 'match', count }), {
          vapidDetails, TTL: 3600, timeout: 10000, topic: 'refill-match',
        });
        stats.sent++;
      } catch (error) {
        const status = (error as { statusCode?: number }).statusCode;
        const claimed = { ...where, subscriptionEnc: next };
        if (status === 410 || status === 404) await prisma.pushDevice.deleteMany({ where: claimed });
        else {
          stats.failed++;
          await prisma.pushDevice.updateMany({ where: claimed, data: { subscriptionEnc: device.subscriptionEnc } });
        }
      }
    } catch { stats.failed++; }
  }
  return stats;
}
