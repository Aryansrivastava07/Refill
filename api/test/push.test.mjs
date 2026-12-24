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
