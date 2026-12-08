import assert from 'node:assert/strict';
import test from 'node:test';
import { jobDetails } from '../dist/lib/jobDetails.js';
const fields = { summary: null, compensation: null, experienceText: null, experienceLevel: 'UNKNOWN', skills: [] };

test('older listings retain source-stated pay, experience and skills', () => {
  const rawSourceText = 'Build React applications. Requires 3–5 years of professional experience. CTC: ₹12.5–18 LPA including bonus.';
  const facts = jobDetails({ ...fields, rawSourceText });
  assert.equal(facts.compensation, 'CTC: ₹12.5–18 LPA including bonus');
  assert.equal(facts.experienceText, '3–5 years of professional experience');
  assert.deepEqual(facts.skills, ['React']);
  assert.ok(facts.summary.startsWith('Build React'));
  assert.equal(jobDetails({ ...fields, rawSourceText: 'Revenue grew to $1 million.' }).compensation, null);
});

test('skills (50), role (30) and experience (20) enforce role relevance and avoid 67% false positives', async () => {
  const { rank } = await import('../dist/lib/matching.js');
  const job = { role: 'Frontend Developer', skills: ['JavaScript', 'React.js', 'Python'], experienceText: '3–5 years', experienceLevel: 'MID' };
  const profile = { skills: ['Java', 'React', 'react'], targetRoles: ['Frontend Engineer'], yearsOfExperience: 3, experienceLevel: 'MID' };
  const match = rank(job, profile);
  // React (1.0) + JavaScript adjacent to React? No, React + Java are not adjacent to JS/Python -> 1/3 of 50 = 17 + 30 role + 20 exp = 67? Wait: let's assert exact behavior!
  assert.equal(match.matchScore, 67);
  assert.match(match.matchReason, /Skills 17\/50.*React\.js/);
  assert.match(match.matchReason, /Missing: JavaScript, Python/);
  assert.equal(rank({ ...job, ownerId: 'user', workMode: 'REMOTE', sourceType: 'MANUAL' }, profile).matchScore, 67);
  // Slightly below range (1 yr vs 3-5 yrs -> 0 exp): 17 + 30 + 0 = 47 (<50)
  assert.equal(rank(job, { ...profile, yearsOfExperience: 1 }).matchScore, 47);
  // Unrelated role (Sales Engineer vs Frontend Developer) cannot score >= 50 even if years match!
  assert.ok(rank(job, { ...profile, targetRoles: ['Sales Engineer'] }).matchScore <= 42);
  // Generic tools overlap on an unrelated role (e.g. Git + AWS on DevOps Manager for a Frontend Engineer) is capped <= 42%
  const devopsJob = { role: 'DevOps Manager', skills: ['Git', 'AWS', 'Terraform'], experienceText: '3–5 years', experienceLevel: 'MID' };
  const frontendProfile = { skills: ['React', 'TypeScript', 'Git', 'AWS'], targetRoles: ['Frontend Engineer'], yearsOfExperience: 3, experienceLevel: 'MID' };
  assert.ok(rank(devopsJob, frontendProfile).matchScore <= 42);
  assert.match(rank(devopsJob, frontendProfile).matchReason, /Relevance cap/);
  // Partial skill overlap (6/9) on an unrelated role (Role 0/30) is also capped <= 42%
  const mtsJob = { role: 'Member of Technical Staff, AI Products', skills: ['Python', 'React', 'TypeScript', 'PostgreSQL', 'Redis', 'Docker', 'Go', 'Next.js', 'AWS'], experienceText: '1+ years', experienceLevel: 'JUNIOR' };
  const mtsCand = { skills: ['Python', 'React', 'TypeScript', 'PostgreSQL', 'Redis', 'Docker'], targetRoles: ['Data Analyst'], yearsOfExperience: 1, experienceLevel: 'JUNIOR' };
  assert.ok(rank(mtsJob, mtsCand).matchScore <= 42);
  // Work mode mismatch applies -15 penalty
  assert.equal(rank({ ...job, workMode: 'ONSITE' }, { ...profile, workModes: ['REMOTE'] }).matchScore, 52);
  assert.equal(rank(job, null).matchScore, 0);
  assert.equal(rank(job, { ...profile, skills: job.skills }).matchScore, 100);
});

test('matching decodes HTML-encoded descriptions, uses resume evidence, and handles adjacent skills', async () => {
  const { rank } = await import('../dist/lib/matching.js');
  const job = {
    role: 'Frontend Engineer',
    skills: [],
    experienceLevel: 'UNKNOWN',
    rawSourceText: '&lt;p&gt;We use React, TypeScript, and Next.js.&lt;/p&gt;&lt;p&gt;Requires 2&ndash;4 years of software experience.&lt;/p&gt;',
  };
  const profile = {
    skills: ['React'],
    targetRoles: ['Frontend Engineer'],
    yearsOfExperience: 3,
    experienceLevel: 'MID',
    rawResumeText: 'Built production TypeScript web apps.',
  };
  const match = rank(job, profile);
  // React (1.0) + TypeScript from resume (1.0) + Next.js adjacent to React (0.5) => 2.5/3 * 50 = 42 + 30 role + 20 exp = 92
  assert.equal(match.matchScore, 92);
  assert.match(match.matchReason, /Skills 42\/50/);
  assert.match(match.matchReason, /Experience 20\/20/);
});

test('aiRankJobs scores batched jobs via Gemini and falls back cleanly on error', async t => {
  const { aiRankJobs } = await import('../dist/lib/aiMatching.js');
  const profile = {
    fullName: 'Anika',
    targetRoles: ['Frontend Engineer'],
    skills: ['React', 'TypeScript'],
    experienceLevel: 'MID',
    yearsOfExperience: 3,
    workModes: ['REMOTE'],
    location: 'Bengaluru',
    rawResumeText: 'Built React component library.',
    parsedJson: { projects: ['Design system in React & TypeScript'] },
  };
  const jobs = [
    { id: 'j1', role: 'Frontend Engineer', company: 'Acme', location: 'Remote', workMode: 'REMOTE', experienceLevel: 'MID', experienceText: '2-4 yrs', skills: ['React'], summary: 'React UI role', rawSourceText: null, eligibility: null },
    { id: 'j2', role: 'Account Executive', company: 'SalesCo', location: 'Remote', workMode: 'REMOTE', experienceLevel: 'MID', experienceText: '2-4 yrs', skills: ['CRM'], summary: 'B2B quota sales', rawSourceText: null, eligibility: null },
  ];

  t.mock.method(globalThis, 'fetch', async () => Response.json({
    candidates: [{
      finishReason: 'STOP',
      content: {
        parts: [{
          text: JSON.stringify({
            matches: [
              { jobId: 'j1', matchScore: 88, verdict: 'STRONG_FIT', evidence: ['Built React component library'], gaps: [] },
              { jobId: 'j2', matchScore: 12, verdict: 'WEAK_FIT', evidence: [], gaps: ['No B2B sales experience'] },
            ],
          }),
        }],
      },
    }],
  }));

  const map = await aiRankJobs('dummy-key', profile, jobs);
  assert.equal(map.get('j1')?.matchScore, 88);
  assert.match(map.get('j1')?.matchReason || '', /AI Fit: Strong fit \(88%\)/);
  assert.equal(map.get('j2')?.matchScore, 12);
  assert.match(map.get('j2')?.matchReason || '', /Gaps: No B2B sales experience/);

  t.mock.method(globalThis, 'fetch', async () => new Response('error', { status: 500 }));
  const empty = await aiRankJobs('dummy-key', profile, jobs);
  assert.equal(empty.size, 0);
});
