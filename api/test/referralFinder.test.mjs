import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildGitHubCandidate,
  buildLinkedInSearchLinks,
  buildPersonalizedMessages,
  classifyContactCategory,
  clearReferralCache,
  extractGroundedProfiles,
  findReferralContacts,
  normalizeLinkedInProfileUrl,
} from '../dist/lib/referralFinder.js';

test('normalizeLinkedInProfileUrl canonicalizes personal profiles and rejects invalid URLs', () => {
  assert.equal(
    normalizeLinkedInProfileUrl('https://in.linkedin.com/in/rohan-sharma-7a2b/?trk=public_profile'),
    'https://www.linkedin.com/in/rohan-sharma-7a2b',
  );
  assert.equal(
    normalizeLinkedInProfileUrl('linkedin.com/in/priya_nair'),
    'https://www.linkedin.com/in/priya_nair',
  );
  assert.equal(normalizeLinkedInProfileUrl('https://www.linkedin.com/company/razorpay/'), null);
  assert.equal(normalizeLinkedInProfileUrl('https://www.linkedin.com/jobs/view/123456'), null);
  assert.equal(normalizeLinkedInProfileUrl('https://www.linkedin.com/in/dir/rohan-sharma'), null);
  assert.equal(normalizeLinkedInProfileUrl('https://www.linkedin.com/in/john-doe-123'), null);
  assert.equal(normalizeLinkedInProfileUrl('https://evil-linkedin.com/in/rohan-sharma'), null);
});

test('classifyContactCategory identifies managers, recruiters, peers, and general employees', () => {
  assert.equal(classifyContactCategory('Engineering Manager - Payments at Razorpay', 'Backend Engineer'), 'MANAGER');
  assert.equal(classifyContactCategory('Technical Recruiter | Talent Acquisition', 'Backend Engineer'), 'RECRUITER');
  assert.equal(classifyContactCategory('Senior Backend Engineer (Go / Node.js)', 'Backend Software Engineer'), 'PEER');
  assert.equal(classifyContactCategory('Brand Marketing Specialist', 'Backend Software Engineer'), 'EMPLOYEE');
});

test('extractGroundedProfiles retains only grounded LinkedIn URLs and unwraps vertex grounding redirects', async () => {
  const mockFetch = async (url) => {
    if (String(url).includes('redirect/abc')) {
      return new Response(null, { status: 302, headers: { location: 'https://in.linkedin.com/in/ananya-sen-dev?trk=1' } });
    }
    return new Response(null, { status: 404 });
  };

  const results = await extractGroundedProfiles({
    company: 'Razorpay',
    role: 'Backend Software Engineer',
    location: 'Bengaluru',
    fetchImpl: mockFetch,
    text: JSON.stringify({
      contacts: [
        {
          name: 'Ananya Sen',
          headline: 'Engineering Manager - Payments at Razorpay',
          location: 'Bengaluru',
          linkedinUrl: 'https://www.linkedin.com/in/ananya-sen-dev',
        },
        {
          name: 'Hallucinated Person',
          headline: 'Recruiter at Razorpay',
          linkedinUrl: 'https://www.linkedin.com/in/not-in-grounding-chunks',
        },
      ],
    }),
    groundingChunks: [
      { uri: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/abc', title: 'Ananya Sen - Engineering Manager | LinkedIn' },
      { uri: 'https://www.linkedin.com/in/karthik-rao-99', title: 'Karthik Rao - Technical Recruiter - Razorpay | LinkedIn' },
      { uri: 'https://www.linkedin.com/in/former-person', title: 'Vikram Singh - Ex-Razorpay Engineer | LinkedIn' },
    ],
  });

  assert.equal(results.length, 2);
  assert.equal(results[0].linkedinUrl, 'https://www.linkedin.com/in/ananya-sen-dev');
  assert.equal(results[0].category, 'MANAGER');
  assert.equal(results[1].name, 'Karthik Rao');
  assert.equal(results[1].category, 'RECRUITER');
  assert.ok(!results.some(r => r.linkedinUrl?.includes('not-in-grounding-chunks')));
  assert.ok(!results.some(r => r.name.includes('Vikram')));
});

test('buildGitHubCandidate extracts social LinkedIn URLs and skips former employees', () => {
  const current = buildGitHubCandidate({
    user: {
      login: 'meera-k',
      name: 'Meera Kulkarni',
      company: '@Razorpay',
      bio: 'Senior Software Engineer building distributed payment ledgers in Bengaluru',
      blog: '',
      location: 'Bengaluru, India',
      html_url: 'https://github.com/meera-k',
      avatar_url: 'https://avatars.githubusercontent.com/u/1?v=4',
      type: 'User',
    },
    socialAccounts: [
      { provider: 'linkedin', url: 'https://in.linkedin.com/in/meera-kulkarni-eng' },
    ],
    company: 'Razorpay',
    role: 'Backend Engineer',
    fromOrgMember: false,
  });

  assert.ok(current);
  assert.equal(current.verifiedProfileUrl, true);
  assert.equal(current.linkedinUrl, 'https://www.linkedin.com/in/meera-kulkarni-eng');
  assert.equal(current.category, 'PEER');

  const former = buildGitHubCandidate({
    user: {
      login: 'old-emp',
      name: 'Rohit Verma',
      company: 'Stripe',
      bio: 'Previously at Ex-Razorpay',
      blog: '',
      location: 'Remote',
      html_url: 'https://github.com/old-emp',
      type: 'User',
    },
    socialAccounts: [],
    company: 'Razorpay',
    role: 'Backend Engineer',
    fromOrgMember: false,
  });
  assert.equal(former, null);

  const formerWithRole = buildGitHubCandidate({
    user: {
      login: 'ex-role-emp',
      name: 'Hitesh Example',
      company: '@smallest-inc',
      bio: 'SDE @smallest-inc | Ex-SDE @Groww',
      blog: '',
      location: 'Bengaluru',
      html_url: 'https://github.com/ex-role-emp',
      type: 'User',
    },
    socialAccounts: [],
    company: 'Groww',
    role: 'Backend Engineer',
    fromOrgMember: false,
  });
  assert.equal(formerWithRole, null);

  const currentWithPrevOther = buildGitHubCandidate({
    user: {
      login: 'curr-emp',
      name: 'Utkarsh Example',
      company: '@Groww',
      bio: 'Backend Engineer @Groww | Ex - @Sharechat',
      blog: '',
      location: 'Bengaluru',
      html_url: 'https://github.com/curr-emp',
      type: 'User',
    },
    socialAccounts: [],
    company: 'Groww',
    role: 'Backend Engineer',
    fromOrgMember: false,
  });
  assert.ok(currentWithPrevOther);
});

test('findReferralContacts degrades gracefully on Gemini errors, builds <=295 char connect notes, and emits search links', async () => {
  clearReferralCache();
  const res = await findReferralContacts({
    company: 'Razorpay Software Private Limited',
    role: 'Backend Engineer',
    location: 'Bengaluru, India',
    geminiKey: 'test-key',
    candidate: {
      fullName: 'Aarav Sharma',
      yearsOfExperience: 2,
      skills: ['TypeScript', 'Node.js', 'PostgreSQL'],
      projects: ['Built high-throughput payment reconciliation engine'],
    },
    deps: {
      searchGeminiContacts: async () => ({ contacts: [], notice: 'Gemini quota reached. Check your quota or try later.' }),
      searchGitHubEmployees: async () => [
        {
          name: 'Meera Kulkarni',
          headline: 'Senior Backend Engineer',
          location: 'Bengaluru',
          category: 'PEER',
          linkedinUrl: 'https://www.linkedin.com/in/meera-kulkarni-eng',
          githubUrl: 'https://github.com/meera-k',
          source: 'github',
          verifiedProfileUrl: true,
          matchReason: 'Lists Razorpay on GitHub with linked LinkedIn',
        },
        {
          name: 'Dev Patel',
          headline: 'Engineering Manager',
          location: 'Mumbai',
          category: 'MANAGER',
          linkedinUrl: null,
          linkedinSearchUrl: 'https://www.linkedin.com/search/results/people/?keywords=Dev%20Patel%20Razorpay',
          githubUrl: 'https://github.com/devp',
          source: 'github',
          verifiedProfileUrl: false,
          matchReason: 'Public GitHub org member',
        },
      ],
    },
  });

  assert.equal(res.contacts.length, 2);
  assert.equal(res.contacts[0].linkedinUrl, 'https://www.linkedin.com/in/meera-kulkarni-eng');
  assert.ok(res.contacts[0].connectNote.startsWith('Hi Meera,'));
  assert.ok(res.contacts[0].connectNote.length <= 295);
  assert.ok(res.contacts[0].dmMessage.includes('Aarav Sharma'));
  assert.ok(res.notice?.includes('Gemini quota reached'));
  assert.equal(res.searchLinks.length, 4);
  assert.deepEqual(res.searchLinks.map(l => l.id), ['managers', 'peers', 'recruiters', 'xray']);

  const extraNote = buildPersonalizedMessages({
    contactName: 'Dr. VeryLongFirstName',
    company: 'Razorpay',
    role: 'Senior Distributed Systems Backend Engineer With Extremely Long Title In Core Payments Infrastructure',
    category: 'MANAGER',
    candidate: {
      fullName: 'Aarav',
      yearsOfExperience: 5,
      skills: ['Distributed Systems', 'Go', 'Kubernetes'],
    },
  });
  assert.ok(extraNote.connectNote.length <= 295);
  assert.equal(buildLinkedInSearchLinks('Groww', 'SDE 1', 'Bengaluru').length, 4);
});
