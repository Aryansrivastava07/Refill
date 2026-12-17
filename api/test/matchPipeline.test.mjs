import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateMatch, experienceBounds } from '../dist/lib/matching.js';
import { currentRecommendations } from '../dist/lib/morningQueue.js';
import { encryptSecret } from '../dist/lib/crypto.js';

const profile = {
  skills: ['React', 'JavaScript'], targetRoles: ['Full Stack Developer'],
  workModes: ['REMOTE'], yearsOfExperience: 1, experienceLevel: 'JUNIOR', location: 'India',
};
const opening = {
  company: 'Example', role: 'Full Stack Engineer', skills: profile.skills,
  workMode: 'REMOTE', location: 'Remote, India', linkStatus: 'OPEN',
  ownerId: null, experienceLevel: 'UNKNOWN',
};

test('eligibility has a distinct review result, separate from exclusions and scored jobs', () => {
  for (const [overrides, decision] of [
    [{ experienceText: '0–2 years' }, 'eligible'],
    [{ experienceText: '1 to 3 yrs' }, 'eligible'],
    [{ minYearsExp: 2 }, 'eligible'],
    [{ minYearsExp: 3 }, 'excluded'],
    [{ rawSourceText: 'Requires 3+ YOE.' }, 'excluded'],
    [{ minYearsExp: 1, experienceText: '1+ years', rawSourceText: '3+ years of experience required.' }, 'excluded'],
    [{ maxYearsExp: 6, rawSourceText: 'Minimum 3 years of experience.' }, 'excluded'],
    [{ role: 'Senior Full Stack Engineer' }, 'excluded'],
    [{ role: 'Sr. Full Stack Engineer' }, 'excluded'],
    [{ experienceLevel: 'STAFF' }, 'excluded'],
    [{ experienceLevel: 'FRESHER' }, 'eligible'],
    [{ workMode: 'ONSITE' }, 'excluded'],
    [{ role: 'Payroll Analyst' }, 'excluded'],
    [{ rawSourceText: '3 years of experience preferred.' }, 'review'],
    [{ experienceLevel: 'MID' }, 'review'],
    [{}, 'review'],
  ]) {
    const result = evaluateMatch({ ...opening, ...overrides }, profile);
    assert.equal(result.decision, decision, JSON.stringify(overrides));
    assert.equal(result.matchScore > 0, decision === 'eligible');
  }
  assert.equal(evaluateMatch({ ...opening, minYearsExp: 2 }, profile).stretch, true);
  assert.equal(evaluateMatch({ ...opening, minYearsExp: 1 }, profile).stretch, false);
  assert.equal(evaluateMatch({ ...opening, minYearsExp: 2 }, { ...profile, allowStretch: false }).decision, 'excluded');
  assert.equal(evaluateMatch({ ...opening, minYearsExp: 3 }, { ...profile, yearsOfExperience: null }).decision, 'review');
  assert.equal(experienceBounds({ ...opening, rawSourceText: 'Requires a 4 year degree. Requires 2 years experience.' }).min, 2);
});

test('posting date contributes up to 10 points independently of scraping and stale scores', () => {
  const now = new Date('2026-12-17T10:00:00Z');
  const job = { ...opening, minYearsExp: 1, scrapedAt: now };
  for (const [age, points] of [[0, 10], [3, 10], [4, 7], [7, 7], [8, 4], [15, 2], [31, 0], [-1, 0], [null, 0]]) {
    const postedAt = age === null ? null : new Date(now.getTime() - age * 86400000);
    const result = evaluateMatch({ ...job, postedAt }, profile, now);
    assert.equal(result.matchScore, 90 + points);
    assert.ok(result.matchReason.includes('Freshness ' + points + '/10'));
  }
  const rows = [
    { ...job, ownerId: 'user', minYearsExp: 3 },
    { ...job, deadline: now }, { ...job, linkStatus: 'EXPIRED' }, { ...job, discoveryExcluded: true },
    { ...opening, ownerId: 'user' }, { ...job, company: 'Older' }, { ...job, company: 'Fresh', postedAt: now },
  ].map(jobLead => ({ jobLead, matchScore: 99, matchReason: 'Old evidence' }));
  const recommendations = currentRecommendations(rows, profile, now);
  assert.deepEqual(recommendations.map(row => row.jobLead.company), ['Fresh', 'Older']);
  assert.ok(recommendations.every(row => !row.matchReason.includes('Old evidence')));
});

test('later catalogue pages compete before Gemini, and only eligible queued jobs reach evidence', async t => {
  const blocked = Array.from({ length: 370 }, (_, i) => ({ ...opening, id: 'blocked-' + i, minYearsExp: 3 }));
  const valid = Array.from({ length: 30 }, (_, i) => ({ ...opening, id: 'valid-' + i, minYearsExp: 1 }));
  const review = { ...opening, id: 'review' };
  const best = { ...opening, id: 'best', minYearsExp: 1, postedAt: new Date() };
  const existing = ['PICKED', 'APPLIED', 'SKIPPED', 'SNOOZED', 'QUEUED'].map(status => ({
    status, id: status, jobLeadId: status, matchScore: 100,
    jobLead: { ...best, ownerId: 'user', id: status, minYearsExp: status === 'QUEUED' ? 3 : 1 },
  }));
  const created = [], evidence = [], vectors = [];
  globalThis.prisma = {
    user: { findUnique: async () => ({ profile, geminiApiKeyEnc: encryptSecret('local-testing-only').encrypted }) },
    queueItem: {
      findMany: async () => existing,
      upsert: async ({ create }) => created.push(create),
      update: async () => ({}),
    },
    jobLead: { findMany: async ({ cursor }) => cursor ? [best, review] : [...blocked, ...valid] },
    $queryRaw: async (_sql, _user, ids) => { vectors.push(...ids); return []; },
  };
  t.after(() => { delete globalThis.prisma; });
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const { jobs } = JSON.parse(JSON.parse(options.body).contents[0].parts[0].text);
    assert.ok(jobs.every(j => j.minYearsExp === 1));
    evidence.push(...jobs.map(j => j.jobId));
    const text = JSON.stringify({ matches: [{ jobId: 'best', evidence: ['React'], gaps: [], matchScore: 1 }] });
    return Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text }] } }] });
  });
  const { syncUserQueue } = await import('../dist/lib/queue.js');
  await syncUserQueue('user');
  assert.ok(vectors.length > 0 && vectors.every(id => id.startsWith('valid-')));
  assert.equal(evidence.length, 12);
  assert.equal(evidence[0], 'best');
  assert.ok(evidence.slice(1).every(id => id.startsWith('valid-')));
  assert.equal(created.find(row => row.jobLeadId === 'review').matchScore, 0);
  assert.ok(!created.some(row => row.jobLeadId.startsWith('blocked-')));
  const winner = created.find(row => row.jobLeadId === 'best');
  assert.equal(winner.matchScore, 100);
  assert.match(winner.matchReason, /Evidence: React/);
});
