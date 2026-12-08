import assert from 'node:assert/strict';
import test from 'node:test';
import { naturalLanguageJobSearch, parseNaturalQuery, scoreSearchMatch } from '../dist/lib/nlSearch.js';

const openReactJob = {
  id: 'open-1',
  role: 'Frontend Engineer',
  company: 'Linear',
  location: 'India (Remote)',
  sourceType: 'ASHBY',
  sourceUrl: 'https://jobs.ashbyhq.com/linear/1',
  applyUrl: 'https://jobs.ashbyhq.com/linear/1/apply',
  attribution: null,
  workMode: 'REMOTE',
  experienceLevel: 'MID',
  experienceText: '2–4 years',
  compensation: null,
  summary: 'Build fast React and TypeScript interfaces.',
  rawSourceText: 'We use React, TypeScript, and modern CSS.',
  eligibility: 'India',
  skills: ['React', 'TypeScript'],
};

const unrelatedRemoteJob = {
  ...openReactJob,
  id: 'open-2',
  role: 'Customer Support Specialist',
  company: 'DemoCo',
  summary: 'Help customers over email and chat.',
  rawSourceText: 'Support tickets and onboarding.',
  skills: ['Salesforce'],
};

test('parseNaturalQuery extracts skills, work mode, level, location, and keywords', () => {
  const intent = parseNaturalQuery('Looking for junior remote React & TypeScript developer roles in Bengaluru');
  assert.deepEqual(intent.workModes, ['REMOTE']);
  assert.deepEqual(intent.experienceLevels, ['JUNIOR']);
  assert.ok(intent.skills.includes('react'));
  assert.ok(intent.skills.includes('typescript'));
  assert.ok(intent.locations.includes('bengaluru'));
  assert.ok(intent.keywords.includes('engineer'));
});

test('scoreSearchMatch scores relevant jobs and filters out mismatched mode or unrelated roles', () => {
  const intent = parseNaturalQuery('remote React TypeScript frontend engineer in India');
  const good = scoreSearchMatch(openReactJob, intent);
  assert.ok(good.score >= 70);
  assert.ok(good.highlights.some(h => h.includes('react')));

  const onsiteJob = { ...openReactJob, workMode: 'ONSITE' };
  assert.equal(scoreSearchMatch(onsiteJob, intent).score, 0);

  assert.equal(scoreSearchMatch(unrelatedRemoteJob, intent).score, 0);
});

test('naturalLanguageJobSearch returns open_jobs without crawling when matches exist, and crawls web when none match', async () => {
  let crawled = false;
  const hit = await naturalLanguageJobSearch(
    { query: 'remote React TypeScript engineer in India' },
    {
      loadOpenJobs: async () => [openReactJob, unrelatedRemoteJob],
      crawlWeb: async () => {
        crawled = true;
        return { candidates: [], crawledSources: ['Himalayas'] };
      },
    },
  );
  assert.equal(hit.source, 'open_jobs');
  assert.equal(crawled, false);
  assert.equal(hit.results.length, 1);
  assert.equal(hit.results[0].id, 'open-1');

  const webJob = {
    ...openReactJob,
    id: 'web-1',
    role: 'Rust Systems Engineer',
    company: 'Oxide',
    skills: ['Rust', 'Linux'],
    summary: 'Systems programming in Rust.',
    rawSourceText: 'Build distributed storage in Rust on Linux.',
    attribution: 'Himalayas',
  };
  const fallback = await naturalLanguageJobSearch(
    { query: 'remote Rust engineer' },
    {
      loadOpenJobs: async () => [openReactJob, unrelatedRemoteJob],
      crawlWeb: async () => {
        crawled = true;
        return { candidates: [webJob], crawledSources: ['Himalayas', 'Remotive'] };
      },
    },
  );
  assert.equal(crawled, true);
  assert.equal(fallback.source, 'web_crawl');
  assert.deepEqual(fallback.crawledSources, ['Himalayas', 'Remotive']);
  assert.equal(fallback.results.length, 1);
  assert.equal(fallback.results[0].origin, 'web_crawl');
});
