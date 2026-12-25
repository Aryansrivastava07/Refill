import assert from 'node:assert/strict';
import test from 'node:test';
import webpush from 'web-push';
import { randomBytes } from 'node:crypto';
import { encryptSecret } from '../dist/lib/crypto.js';

const pair = webpush.generateVAPIDKeys();
const vapid = { ...pair, subject: 'https://refill.example' };
const subscription = {
  endpoint: 'https://fcm.googleapis.com/fcm/send/abc:def-ghi_123',
  keys: { auth: randomBytes(16).toString('base64url'), p256dh: webpush.generateVAPIDKeys().publicKey },
};

const profile = {
  skills: ['React'], targetRoles: ['Frontend Developer'], yearsOfExperience: 1,
  experienceLevel: 'JUNIOR', workModes: ['REMOTE'], location: 'India',
};
const jobLead = {
  id: 'job', ownerId: 'u', role: 'Frontend Developer', company: 'Private employer',
  skills: ['React'], workMode: 'REMOTE', location: 'India', minYearsExp: 3, experienceLevel: 'UNKNOWN',
};
let device, claimed, deleted, where;
globalThis.prisma = {
  user: { findMany: async query => {
    where = query.where;
    return [{ id: 'u', profile, sessions: [{ pushDevices: [device] }] }];
  } },
  queueItem: { findMany: async () => [{ jobLead, matchScore: 99 }] },
  pushDevice: {
    deleteMany: async query => { if (query.where.endpointHash) deleted = query.where; },
    updateMany: async query => {
      if (claimed && query.data.lastDigestDay) return { count: 0 };
      claimed = query.data.lastDigestDay;
      return { count: 1 };
    },
  },
};
const { pushDigests, subscriptionSchema, vapidConfig, deviceHash } = await import('../dist/lib/push.js');
const db = globalThis.prisma;
delete globalThis.prisma;

test('Web Push accepts valid keys and rejects unknown endpoints and mismatched VAPID pairs', () => {
  const config = { VAPID_PUBLIC_KEY: pair.publicKey, VAPID_PRIVATE_KEY: pair.privateKey, VAPID_SUBJECT: vapid.subject };
  assert.deepEqual(vapidConfig(config), vapid);
  assert.equal(vapidConfig({ ...config, VAPID_PUBLIC_KEY: subscription.keys.p256dh }), null);
  const checked = subscriptionSchema.parse(subscription);
  const request = webpush.generateRequestDetails(checked, 'test', { vapidDetails: vapid });
  assert.ok(request.headers.Authorization.startsWith('vapid '));
  for (const endpoint of ['https://localhost/x', 'https://fcm.googleapis.com.invalid/x', 'https://fcm.googleapis.com@other.example/x', 'http://fcm.googleapis.com/x']) {
    assert.equal(subscriptionSchema.safeParse({ ...subscription, endpoint }).success, false);
  }
  assert.equal(subscriptionSchema.safeParse({ ...subscription, keys: { ...subscription.keys, p256dh: 'invalid' } }).success, false);
});

test('push claims one eligible digest per device in IST, with safe expiry and retries', async () => {
  const now = new Date('2026-12-17T19:00:00Z');
  device = { endpointHash: deviceHash(subscription.endpoint), sessionHash: 'test', subscriptionEnc: encryptSecret(JSON.stringify(subscription)).encrypted };
  const sent = [];
  const send = async (sub, payload) => sent.push({ sub, payload });
  assert.equal((await pushDigests(now, send, null)).processed, 0);
  assert.equal((await pushDigests(now, send, vapid)).processed, 0);
  assert.ok(where.digestEnabled);
  assert.equal(where.digestTimeIst.lte, '00:30');
  assert.equal(sent.length, 0);
  jobLead.minYearsExp = 1;
  await Promise.all([pushDigests(now, send, vapid), pushDigests(now, send, vapid)]);
  assert.equal(sent.length, 1);
  assert.equal(claimed, '2026-12-18');
  assert.deepEqual(sent[0].sub, subscription);
  assert.deepEqual(JSON.parse(sent[0].payload), { type: 'morning' });
  const reject = statusCode => async () => { throw { statusCode }; };
  claimed = null;
  assert.equal((await pushDigests(now, reject(429), vapid)).failures, 1);
  assert.equal(claimed, null);
  await pushDigests(now, reject(410), vapid);
  assert.equal(deleted.endpointHash, device.endpointHash);
  assert.equal(deleted.sessionHash, device.sessionHash);
});

test('strong match alerts require opt-in and claim a single device checkpoint', async () => {
  const { matchAlerts, withAlerts, alertsEnabled } = await import('../dist/lib/matchAlerts.js')
  const now = new Date()
  const d = { endpointHash: deviceHash(subscription.endpoint), sessionHash: 'test', session: { userId: 'u' },
    subscriptionEnc: encryptSecret(JSON.stringify(subscription)).encrypted }
  db.pushDevice.findMany = async () => [{ ...d }]
  db.pushDevice.updateMany = async ({ where, data }) => {
    if (where.subscriptionEnc !== d.subscriptionEnc) return { count: 0 }
    Object.assign(d, data)
    return { count: 1 }
  }
  db.careerPlan = { findUnique: async () => null }
  db.candidateProfile = { findUnique: async () => profile }
  db.queueItem.findMany = async () => []
  db.jobLead = { findMany: async () => [{ ...jobLead, minYearsExp: 1, applyUrl: '' }] }
  const deliveries = []
  const send = async (_, data) => deliveries.push(JSON.parse(data))
  assert.equal(alertsEnabled(d.subscriptionEnc), false)
  await matchAlerts('u', now, send, vapid)
  assert.equal(deliveries.length, 0)
  d.subscriptionEnc = withAlerts(d.subscriptionEnc, now.getTime() - 5000)
  await Promise.all([matchAlerts('u', now, send, vapid), matchAlerts('u', now, send, vapid)])
  await matchAlerts('u', now, send, vapid)
  assert.deepEqual(deliveries, [{ type: 'match', count: 1 }])
})

test('follow-up reminders observe IST, the selected delay and daily claims', async () => {
  const { pushFollowUps } = await import('../dist/lib/push.js')
  const sent = []
  let claimed = false
  const send = async (_, body) => sent.push(JSON.parse(body))
  db.careerPlan = {
    findMany: async () => [{ userId: 'u', followUpDays: 3 }],
    updateMany: async ({ where, data }) => {
      assert.equal(where.reminders, true)
      assert.equal(data.lastReminderDay, '2026-12-25')
      if (claimed) return { count: 0 }
      claimed = true
      return { count: 1 }
    },
  }
  db.queueItem.findFirst = async ({ where }) => {
    assert.equal(where.appliedAt.lte.toISOString(), '2026-12-22T03:30:00.000Z')
    assert.equal(where.historyHidden, false)
    assert.equal(where.outcome, null)
    return { id: 'q' }
  }
  db.pushDevice.findMany = async () => [{ subscriptionEnc: encryptSecret(JSON.stringify(subscription)).encrypted }]
  await pushFollowUps(new Date('2026-12-25T03:29:00Z'), send, vapid)
  assert.equal(sent.length, 0)
  const now = new Date('2026-12-25T03:30:00Z')
  await Promise.all([pushFollowUps(now, send, vapid), pushFollowUps(now, send, vapid)])
  assert.deepEqual(sent, [{ type: 'followup' }])
})
