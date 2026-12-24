import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyTailoredCv } from '../dist/lib/cvVerifier.js';
import { buildCanonicalLatexPreview, checkAtsParseability } from '../dist/lib/atsChecker.js';
import { shouldQueueAsyncExtraction } from '../dist/lib/capture.js';
import { buildCandidateEmbeddingText, toPgVectorLiteral } from '../dist/lib/embeddings.js';
import { mergeCandidateSkill } from '../dist/lib/matching.js';

const canonicalProfile = {
  skills: ['TypeScript', 'React', 'Node.js', 'PostgreSQL', 'Docker'],
  yearsOfExperience: 2.0,
  rawResumeText: [
    'Aarav Sharma',
    'aarav@example.dev | +91-9876543210 | github.com/aarav',
    'Experience',
    'Acme FinTech | Software Engineer | Jun 2023 - Present | Bengaluru',
    'Built TypeScript payment webhook services and PostgreSQL reporting pipelines.',
    'Projects',
    'Distributed Cache Engine — Implemented LRU cache and Raft consensus in Go.',
    'Education',
    'NIT Surathkal | B.Tech Computer Science | 2019 - 2023',
  ].join('\n'),
  parsedJson: {
    fullName: 'Aarav Sharma',
    skills: ['TypeScript', 'React', 'Node.js', 'PostgreSQL', 'Docker'],
    projects: ['Distributed Cache Engine using Go and Redis'],
  },
};

const validStructuredCv = {
  fullName: 'Aarav Sharma',
  headline: 'Software Engineer',
  contactLine: ['aarav@example.dev', '+91-9876543210', 'github.com/aarav'],
  summary: 'Software engineer with 2 years of experience building TypeScript and Node.js systems.',
  skillGroups: [
    { label: 'Languages & Frameworks', skills: ['TypeScript', 'ReactJS', 'Node', 'Postgres', 'Go'] },
  ],
  sections: [
    {
      title: 'Experience',
      items: [
        {
          heading: 'Software Engineer',
          subheading: 'Acme FinTech',
          dateOrMeta: 'Jun 2023 - Present',
          location: 'Bengaluru',
          bullets: ['Reduced API p99 latency by 42% using PostgreSQL read replicas and Node.js workers.'],
        },
      ],
    },
    {
      title: 'Education',
      items: [
        {
          heading: 'NIT Surathkal',
          subheading: 'B.Tech Computer Science',
          dateOrMeta: '2019 - 2023',
          location: 'Surathkal',
          bullets: [],
        },
      ],
    },
  ],
};

test('verifyTailoredCv passes clean canonical CV and recognizes skill aliases', () => {
  const report = verifyTailoredCv(validStructuredCv, canonicalProfile);
  assert.equal(report.passed, true);
  assert.equal(report.violations.length, 0);
});

test('verifyTailoredCv catches fabricated company, dates, education, inflated experience, and unverified skills', () => {
  const tampered = {
    ...validStructuredCv,
    summary: 'Staff engineer with 6 years of experience scaling cloud infrastructure.',
    skillGroups: [
      { label: 'Core', skills: ['TypeScript', 'Rust', 'Terraform'] },
    ],
    sections: [
      {
        title: 'Experience',
        items: [
          {
            heading: 'Principal Systems Architect',
            subheading: 'FakeCorp Global',
            dateOrMeta: '2018 - 2025',
            location: 'Bengaluru',
            bullets: ['Led 40 engineers across Rust microservices.'],
          },
        ],
      },
      {
        title: 'Education',
        items: [
          {
            heading: 'Stanford University',
            subheading: 'M.S. Artificial Intelligence',
            dateOrMeta: '2020 - 2022',
            location: 'USA',
            bullets: [],
          },
        ],
      },
    ],
  };

  const report = verifyTailoredCv(tampered, canonicalProfile);
  assert.equal(report.passed, false);

  const errorFields = report.violations.filter(v => v.severity === 'ERROR').map(v => v.field);
  assert.ok(errorFields.includes('Experience.roleOrCompany'));
  assert.ok(errorFields.includes('Experience.companyOrRole'));
  assert.ok(errorFields.includes('Experience.dateRange'));
  assert.ok(errorFields.includes('Education.institution'));
  assert.ok(errorFields.includes('Education.degree'));
  assert.ok(errorFields.includes('yearsOfExperience'));

  const unverifiedSkills = report.violations.filter(v => v.field === 'UNVERIFIED_SKILL' && v.severity === 'WARN').map(v => v.claimed);
  assert.deepEqual(unverifiedSkills, ['Rust', 'Terraform']);
});

test('checkAtsParseability scores clean CV high and validates generated canonical LaTeX', () => {
  const tex = buildCanonicalLatexPreview(validStructuredCv);
  const report = checkAtsParseability({
    structured: validStructuredCv,
    plainText: 'Aarav Sharma\naarav@example.dev\n+91-9876543210\ngithub.com/aarav\nTypeScript React Node.js',
    latexSource: tex,
    targetSkills: ['TypeScript', 'Node.js', 'PostgreSQL', 'Kubernetes'],
  });
  assert.equal(report.score >= 85, true);
  assert.equal(report.checks.find(c => c.id === 'latex_safety')?.status, 'PASS');
  assert.equal(report.checks.find(c => c.id === 'layout_order')?.status, 'PASS');
  assert.deepEqual(report.matchedKeywords, ['TypeScript', 'Node.js', 'PostgreSQL']);
  assert.deepEqual(report.missingKeywords, ['Kubernetes']);
});

test('checkAtsParseability catches header traps, unescaped LaTeX specials, multicolumn traps, and long bullets', () => {
  const brokenTex = [
    '\\fancyhead{aarav@example.dev}',
    '\\begin{document}',
    '\\begin{multicols}{2}',
    '\\section{Experience}',
    'Improved speed by 50% and saved $200 using C_sharp {unclosed',
    '\\begin{tabular}{ll} \\item bullet in table \\end{tabular}',
    '\\end{multicols}',
    '\\end{document}',
  ].join('\n');

  const longBullet = 'Designed and implemented a comprehensive distributed observability platform spanning more than forty words across multiple ingestion clusters to reduce latency spikes and coordinate incident alerts across microservices and database shards in production environments with automatic remediation hooks and cross-region failover triggers.';
  const brokenStructured = {
    ...validStructuredCv,
    contactLine: [],
    sections: [
      {
        title: 'Profile',
        items: [{ heading: 'Engineer', subheading: '', dateOrMeta: '', location: '', bullets: [longBullet] }],
      },
    ],
  };

  const report = checkAtsParseability({
    structured: brokenStructured,
    plainText: 'No email here',
    latexSource: brokenTex,
    targetSkills: ['Rust', 'Go', 'Kafka', 'Redis'],
  });

  const byId = Object.fromEntries(report.checks.map(c => [c.id, c]));
  assert.equal(byId.contact_header_trap?.status, 'FAIL');
  assert.equal(byId.latex_safety?.status, 'FAIL');
  assert.equal(byId.layout_order?.status, 'FAIL');
  assert.equal(byId.standard_headings?.status, 'WARN');
  assert.equal(byId.bullet_length?.status, 'WARN');
  assert.equal(byId.jd_keywords?.status, 'WARN');
  assert.ok(report.score < 50);
});

test('shouldQueueAsyncExtraction routes only short-caption heavy social/reel URLs to IngestionTask', () => {
  assert.equal(shouldQueueAsyncExtraction({ url: 'https://www.instagram.com/reel/DgpmaiaSEXn/' }), true);
  assert.equal(shouldQueueAsyncExtraction({ url: 'https://youtu.be/abc123', text: 'check this out' }), true);
  assert.equal(
    shouldQueueAsyncExtraction({
      url: 'https://www.instagram.com/reel/DgpmaiaSEXn/',
      text: 'Razorpay is hiring Software Engineer Backend (0-2 yrs) in Bengaluru. Apply at https://boards.greenhouse.io/razorpay/jobs/12345',
    }),
    false,
  );
  assert.equal(shouldQueueAsyncExtraction({ url: 'https://boards.greenhouse.io/razorpay/jobs/123' }), false);
  assert.equal(shouldQueueAsyncExtraction({ url: 'https://www.instagram.com/reel/DgpmaiaSEXn/', file: { name: 'clip.mp4', mimeType: 'video/mp4', base64: 'AA==' } }), false);
});

test('buildCandidateEmbeddingText and toPgVectorLiteral format 768-dim vectors cleanly', () => {
  const txt = buildCandidateEmbeddingText({
    targetRoles: ['Backend Engineer'],
    experienceLevel: 'JUNIOR',
    yearsOfExperience: 2,
    skills: ['Go', 'PostgreSQL'],
    workModes: ['HYBRID'],
    location: 'Bengaluru',
    parsedJson: { projects: ['API Gateway'] },
  });
  assert.match(txt, /Backend Engineer/);
  assert.match(txt, /JUNIOR/);
  assert.equal(toPgVectorLiteral([0.1, -0.25]), '[0.1000000,-0.2500000]');
  assert.throws(() => toPgVectorLiteral([Number.NaN]));
});

test('mergeCandidateSkill deduplicates canonical skill aliases cleanly', () => {
  const same = mergeCandidateSkill(['React', 'PostgreSQL'], 'ReactJS');
  assert.equal(same.added, false);
  assert.deepEqual(same.skills, ['React', 'PostgreSQL']);

  const added = mergeCandidateSkill(['React', 'PostgreSQL'], 'AWS');
  assert.equal(added.added, true);
  assert.deepEqual(added.skills, ['React', 'PostgreSQL', 'AWS']);
});
