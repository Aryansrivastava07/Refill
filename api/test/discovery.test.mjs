import assert from 'node:assert/strict';
import test from 'node:test';
import { ashby } from '../dist/scrapers/ats.js';
import { himalayas, remotive } from '../dist/scrapers/remote.js';
import { leadKey } from '../dist/lib/leadKey.js';

test('deduplication preserves job identifiers and ignores tracking', () => {
  const first = leadKey(' Example Co ', 'UI Engineer', 'https://example.org/jobs?id=1&utm_source=feed#apply');
  assert.equal(first, leadKey('example co', 'UI   Engineer', 'https://example.org/jobs?id=1'));
  assert.notEqual(first, leadKey('Example Co', 'UI Engineer', 'https://example.org/jobs?id=2'));
  assert.notEqual(
    leadKey('Example Co', 'UI Engineer', 'urn:tg-video:clip1'),
    leadKey('Example Co', 'UI Engineer', 'urn:tg-video:clip2'),
  );
});

test('Ashby accepts nullable remote metadata and excludes unlisted jobs', async t => {
  const job = { title: 'Engineer', jobUrl: 'https://jobs.ashbyhq.com/demo/role', applyUrl: 'https://jobs.ashbyhq.com/demo/role/apply', location: 'India', isRemote: null };
  t.mock.method(globalThis, 'fetch', async () => Response.json({ jobs: [job, { ...job, isListed: false }] }));
  const jobs = await ashby('demo').load();
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].applyUrl, job.applyUrl);
});

test('Himalayas keeps original apply and attribution links on eligible listings', async t => {
  const job = { title: 'Designer', companyName: 'Example', applicationLink: 'https://example.org/jobs?id=2&utm_source=himalayas', guid: 'https://himalayas.app/companies/example/jobs/designer', locationRestrictions: ['India'] };
  t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(new URL(url).searchParams.get('country'), 'IN');
    return Response.json({ jobs: [job, { ...job, locationRestrictions: ['USA'] }, { ...job, expiryDate: 1 }] });
  });
  const rows = await himalayas.load();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].sourceUrl, job.guid);
  assert.equal(rows[0].applyUrl, job.applicationLink);
});

test('Remotive includes worldwide roles and excludes explicit India restrictions', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ jobs: ['Worldwide','India','Worldwide excluding India','USA'].map(location => ({
    title: 'Designer', company_name: 'Example', candidate_required_location: location, url: 'https://remotive.com/jobs/1',
  })) }));
  assert.deepEqual((await remotive.load()).map(j => j.location), ['Worldwide','India']);
});
