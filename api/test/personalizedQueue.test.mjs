import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateMatch, rank } from '../dist/lib/matching.js';
import { currentRecommendations } from '../dist/lib/morningQueue.js';

const skills = ['React', 'JavaScript', 'SQL', 'Git'];
const profile = { targetRoles: ['Frontend Developer'], skills, yearsOfExperience: 1, experienceLevel: 'JUNIOR',
  workModes: ['REMOTE', 'ONSITE'], onsiteCities: ['Noida'], location: 'Noida' };
const base = { role: 'React Developer', skills, workMode: 'REMOTE', location: 'Remote, India', ownerId: null,
  experienceLevel: 'JUNIOR', company: 'Example', linkStatus: 'OPEN' };
const stretch = { ...base, id: 'stretch', experienceText: '2-4 years' };
const senior = { ...base, id: 'senior', minYearsExp: 3, maxYearsExp: 5 };

test('confirmed eligibility precedes all skill points', () => {
  assert.equal(rank(senior, profile).matchScore, 0);
  assert.equal(rank({ ...base, experienceText: '0-2 years' }, profile).matchScore, 90);
  assert.match(rank(stretch, profile).matchReason, /Stretch role: Requires 2 years. You have 1/);
  assert.equal(rank(stretch, { ...profile, allowStretch: false }).matchScore, 0);
  assert.equal(rank({ ...base, role: 'Backend Engineer' }, profile).matchScore, 0);
  assert.equal(rank({ ...base, role: 'Full Stack Engineer' }, profile).matchScore, 0);
  assert.ok(rank({ ...base, role: 'Full Stack Engineer' }, { ...profile, allowAdjacentRoles: true }).matchScore >= 50);
  assert.equal(rank({ ...base, workMode: 'ONSITE', location: 'Bengaluru' }, profile).matchScore, 0);
  assert.ok(rank({ ...base, workMode: 'ONSITE', location: 'Noida, India' }, profile).matchScore >= 50);
  assert.equal(rank({ ...base, workMode: 'ONSITE' }, { ...profile, workModes: ['REMOTE'] }).matchScore, 0);
  assert.equal(rank({ ...base, location: 'US only' }, profile).matchScore, 0);
  assert.ok(rank({ ...base, experienceText: '3+ years' }, { ...profile, yearsOfExperience: 9 }).matchScore >= 50);
  assert.ok(rank({ ...base, experienceText: 'up to 2 years' }, profile).matchScore >= 50);
  assert.ok(rank({ ...base, rawSourceText: '5 years of experience preferred.' }, profile).matchScore >= 50);
  assert.equal(evaluateMatch(senior, { ...profile, yearsOfExperience: null }).decision, 'review');
  const job = { ...base, skills: ['React', 'SQL'], rawSourceText: 'Required: React. Nice to have: SQL.' };
  assert.ok(rank(job, { ...profile, skills: ['React'] }).matchScore > rank(job, { ...profile, skills: ['SQL'] }).matchScore);
});

test('stale and incompatible saved jobs stay out of recommendations and never reach vector ranking', async t => {
  const created = [], updated = [];
  const stale = { id: 'old', jobLeadId: 'oldjob', status: 'QUEUED', jobLead: { ...senior, id: 'oldjob' },
    matchScore: 99, matchReason: 'AI Fit: Strong fit (99%)' };
  const saved = { ...stale, id: 'saved', jobLeadId: 'owned', jobLead: { ...senior, id: 'owned', ownerId: 'u' } };
  const history = { ...stale, id: 'history', status: 'APPLIED', jobLeadId: 'applied', jobLead: { ...senior, id: 'applied' } };
  let vectorCalls = 0;
  globalThis.prisma = {
    user: { findUnique: async () => ({ id: 'u', profile }) },
    $queryRaw: async () => ++vectorCalls === 1 ? [{ vec: '[0]' }] : [],
    jobLead: { findMany: async query => { assert.equal(query.take, 400); return [senior, stretch]; } },
    queueItem: { findMany: async () => [stale, saved, history],
      update: async query => updated.push(query), upsert: async query => created.push(query.create) },
  };
  const { syncUserQueue } = await import('../dist/lib/queue.js');
  await syncUserQueue('u', { skipAi: true });
  assert.equal(vectorCalls, 0);
  assert.deepEqual(created.map(row => row.jobLeadId), ['stretch']);
  assert.deepEqual(updated.map(row => [row.where.id, row.data.matchScore]), [['old', 0], ['saved', 0]]);
  const digest = currentRecommendations([stale, saved, { jobLead: stretch, matchScore: 0 }], profile);
  assert.deepEqual(digest.map(row => row.jobLead.id), ['stretch']);
  assert.match(digest[0].matchReason, /Stretch role/);
  assert.equal(digest[0].decision, 'eligible');
  t.after(() => { delete globalThis.prisma; });
  await t.test('Telegram rechecks the current profile before choosing the digest', async t => {
    const messages = [];
    t.mock.method(globalThis, 'fetch', async (_, options) => {
      messages.push(JSON.parse(options.body).text);
      return Response.json({ ok: true, result: {} });
    });
    globalThis.prisma.user.findMany = async () => [{ id: 'u', profile, telegramChatId: 'test' }];
    globalThis.prisma.user.updateMany = async () => ({ count: 1 });
    globalThis.prisma.queueItem.findMany = async () => [
      stale, saved, { jobLead: { ...base, experienceLevel: 'UNKNOWN' }, matchScore: 99 },
      { jobLead: { ...stretch, company: 'Eligible' }, matchScore: 0 },
    ];
    const { digests } = await import('../dist/lib/telegram.js');
    assert.equal((await digests()).created, 1);
    assert.match(messages[0], /Eligible/);
    assert.doesNotMatch(messages[0], /Example/);
  });
});
