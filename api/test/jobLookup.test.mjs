import assert from 'node:assert/strict';
import test from 'node:test';
import { applicationDate, statedDeadline, lookupJob, parseJobPage } from '../dist/lib/jobLookup.js';
import { fallbackLeadFromSource } from '../dist/lib/publicPost.js';

const identity = { company: 'Acme', role: 'Frontend Engineer', location: 'Bengaluru' };
const direct = 'https://jobs.lever.co/acme/123';
const reel = 'https://www.instagram.com/reel/abc/';
const html = (overrides = {}) => '<script type="application/ld+json">' + JSON.stringify({
  '@graph': [{ '@type': 'JobPosting', title: identity.role, hiringOrganization: { name: identity.company },
    jobLocation: { address: { addressLocality: 'Bangalore' } },
    description: '<p>Build dashboards with React. 2–4 years of experience.</p>',
    validThrough: '2028-03-31', datePosted: '2028-03-01', skills: ['TypeScript', 'React'],
    qualifications: 'BTech or equivalent', jobLocationType: 'TELECOMMUTE',
    baseSalary: { currency: 'INR', value: { minValue: 800000, maxValue: 1200000, unitText: 'YEAR' } },
    ...overrides }],
}) + '</script>';

test('reads the actual listing and searches even if a reel supplies an application link', async () => {
  const calls = [];
  const job = await lookupJob({ ...identity, sourceUrl: reel, sourceText: 'Apply at ' + direct }, {
    search: async (...args) => { calls.push(args); return [{ url: direct }, { url: reel }]; },
    fetchPage: async url => { assert.equal(url, direct); return { html: html(), finalUrl: url }; },
  });
  assert.deepEqual(calls, [['Acme', 'Frontend Engineer', 'Bengaluru']]);
  assert.equal(job.applyUrl, direct);
  assert.equal(job.deadline.toISOString(), '2028-03-31T18:29:59.999Z');
  assert.deepEqual([job.minYearsExp, job.maxYearsExp], [2, 4]);
  assert.equal(job.workMode, 'REMOTE');
  assert.equal(job.eligibility, 'BTech or equivalent');
  assert.ok(job.skills.includes('TypeScript'));
  assert.match(job.compensation, /800000.*1200000/);
});

test('unrelated employers, roles, and locations are rejected even from ATS pages', async () => {
  for (const other of [{ hiringOrganization: { name: 'Acme Labs' } }, { title: 'Backend Engineer' },
    { jobLocation: { address: { addressLocality: 'Pune' } } }, { title: 'Senior Frontend Engineer' }]) {
    assert.equal(parseJobPage(html(other), direct, identity), null);
  }
  const job = await lookupJob({ ...identity, sourceUrl: reel }, {
    search: async () => [{ url: direct + '0' }, { url: direct }],
    fetchPage: async url => ({ html: url === direct ? html() : html({ title: 'Sales Executive' }), finalUrl: url }),
  });
  assert.equal(job.applyUrl, direct);
});

test('an explicit link can identify the employer and role without a usable caption or Gemini', async () => {
  const result = await lookupJob({ company: 'Instagram Reel', role: 'Saved Hiring Reel', sourceUrl: reel, sourceText: direct }, {
    fetchPage: async url => ({ html: html(), finalUrl: url }),
    search: async () => { throw Error('A placeholder must not be used as the query'); },
  });
  assert.equal(result.company, 'Acme');
  assert.equal(result.role, 'Frontend Engineer');
});

test('plain pages, closed listings, malformed markup and unavailable providers', async () => {
  const page = '<title>Frontend Engineer at Acme</title><h1>Frontend Engineer</h1><p>Apply by 12 January 2028. Applications have closed.</p>';
  const job = parseJobPage(page, direct, identity);
  assert.equal(job.closed, true);
  assert.equal(job.deadline.toISOString(), '2028-01-12T18:29:59.999Z');
  assert.equal(statedDeadline('Posted on 03/05/2027'), null);
  assert.equal(applicationDate('2027-02-30'), null);
  assert.equal(applicationDate('2027-12-31T12:30:00Z').getUTCHours(), 12);
  assert.equal(parseJobPage('<script type="application/ld+json">bad</script>', direct, identity), null);
  assert.equal(await lookupJob({ ...identity, sourceText: direct }, {
    search: async () => { throw Error('offline'); }, fetchPage: async () => { throw Error('blocked'); },
  }), null);
});

test('labelled caption data is enough for a company and role query without a model', () => {
  const result = fallbackLeadFromSource('Company: Acme\nRole: Frontend Engineer\nSkills: React', reel);
  assert.equal(result.company, identity.company);
  assert.equal(result.role, identity.role);
});

test('a unique employer board opening fills missing fields when the web search is unavailable', async () => {
  const row = { ...identity, applyUrl: direct, description: 'Build React apps. Apply till 15/04/2028.',
    compensation: '12 LPA', skills: ['React'], remote: true };
  const search = async () => [];
  const job = await lookupJob(identity, { search, boards: async () => [row] });
  assert.equal(job.applyUrl, direct);
  assert.equal(job.deadline.toISOString(), '2028-04-15T18:29:59.999Z');
  assert.equal(job.compensation, '12 LPA');
  assert.equal(await lookupJob(identity, { search, boards: async () => [row, { ...row, applyUrl: direct + '4' }] }), null);
});

test('a dated repost cannot replace the employer URL or supply a speculative deadline', async () => {
  const repost = 'https://example.org/jobs/copy';
  const job = await lookupJob({ ...identity, sourceText: 'Apply here ' + direct }, {
    search: async () => [{ url: repost }],
    fetchPage: async url => ({ html: url === direct ? html({ validThrough: null }) : html(), finalUrl: url }),
  });
  assert.equal(job.applyUrl, direct);
  assert.equal(job.deadline, null);
});
