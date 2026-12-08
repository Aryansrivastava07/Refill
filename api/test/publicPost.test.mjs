import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canonicalizePublicPostUrl,
  extractPostMediaFromHtml,
  extractPostTextFromHtml,
  fallbackLeadFromSource,
  fetchPublicPostContent,
  isSafePublicUrl,
  isSharedPostUrl,
  parseDuckDuckGoResults,
  pickBestExternalApplyUrl,
} from '../dist/lib/publicPost.js';
import { resolveApplyUrl } from '../dist/lib/capture.js';
import { jobDetails } from '../dist/lib/jobDetails.js';
import { extract, extractFromUrl, leadSchema, readPublicPost } from '../dist/lib/gemini.js';

test('isSafePublicUrl blocks private, loopback, metadata, and credentialed URLs', async () => {
  assert.equal(await isSafePublicUrl('http://127.0.0.1/test'), false);
  assert.equal(await isSafePublicUrl('http://localhost:4000/api'), false);
  assert.equal(await isSafePublicUrl('http://169.254.169.254/latest/meta-data'), false);
  assert.equal(await isSafePublicUrl('http://10.0.0.5/'), false);
  assert.equal(await isSafePublicUrl('https://user:pass@example.com/'), false);
  assert.equal(await isSafePublicUrl('https://1.1.1.1/'), true);
});

test('extractPostTextFromHtml extracts Instagram embed captions and ignores login walls', () => {
  const igHtml = `
    <html><head><meta property="og:title" content="Hiring Frontend Engineer at Acme"/></head>
    <body><div class="Caption">Hiring React & TypeScript Engineer in Bengaluru. Apply at https://acme.example/jobs</div></body></html>
  `;
  const extracted = extractPostTextFromHtml(igHtml, 'https://www.instagram.com/reel/ABC123/embed/captioned/');
  assert.match(extracted, /Hiring React & TypeScript Engineer in Bengaluru/);
  assert.match(extracted, /https:\/\/acme\.example\/jobs/);

  const loginWall = `<html><head><meta property="og:title" content="Login • Instagram"/></head><body>Log in to Instagram</body></html>`;
  assert.equal(extractPostTextFromHtml(loginWall, 'https://www.instagram.com/reel/ABC123/'), '');
});

test('readPublicPost accepts canonicalized url_context retrievedUrl when tracking params are stripped', async t => {
  t.mock.method(globalThis, 'fetch', async url => {
    const u = String(url);
    if (u.includes('generativelanguage.googleapis.com')) {
      return Response.json({
        candidates: [{
          finishReason: 'STOP',
          content: { parts: [{ text: 'Hiring Product Engineer at Razorpay in Bengaluru. 2+ years experience.' }] },
          urlContextMetadata: {
            urlMetadata: [{
              retrievedUrl: 'https://www.instagram.com/reel/ABC123/',
              urlRetrievalStatus: 'URL_RETRIEVAL_STATUS_SUCCESS',
            }],
          },
        }],
      });
    }
    return new Response('Login • Instagram', { status: 200 });
  });

  const text = await readPublicPost('dummy-key', 'https://instagram.com/reel/ABC123/?igsh=xyz');
  assert.match(text, /Razorpay/);
});

test('fallbackLeadFromSource extracts company, role, skills, email, and apply link when Gemini is unavailable', () => {
  const lead = fallbackLeadFromSource(
    'Razorpay is hiring Frontend Engineer in Bengaluru. Remote option available. Requires React, TypeScript, and Docker with 2+ years of experience. Send resume to jobs@razorpay.example or apply at https://razorpay.com/jobs/1',
    'https://www.instagram.com/reel/ABC123/',
  );
  assert.equal(lead.company, 'Razorpay');
  assert.equal(lead.role, 'Frontend Engineer');
  assert.equal(lead.recruiterEmail, 'jobs@razorpay.example');
  assert.equal(lead.applyUrl, 'https://razorpay.com/jobs/1');
  assert.equal(lead.workMode, 'REMOTE');
  assert.ok(lead.skills.includes('React'));
  assert.ok(lead.skills.includes('TypeScript'));

  const bareReel = fallbackLeadFromSource('', 'https://www.instagram.com/reel/XYZ/');
  assert.equal(bareReel.company, 'Instagram Reel');
  assert.equal(bareReel.applyUrl, '');

  const directAts = fallbackLeadFromSource('', 'https://boards.greenhouse.io/acme/jobs/123');
  assert.equal(directAts.applyUrl, 'https://boards.greenhouse.io/acme/jobs/123');
});

test('extract normalizes nullable fields, informal placeholders, and partial leads', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    candidates: [{
      finishReason: 'STOP',
      content: {
        parts: [{
          text: JSON.stringify({
            company: null,
            role: 'Backend Intern',
            location: 'N/A',
            workMode: 'Remote',
            experienceLevel: 'internship',
            summary: 'Build Node.js APIs.',
            compensation: null,
            experienceText: null,
            eligibility: '2026 graduates',
            deadline: 'Rolling',
            recruiterEmail: 'N/A',
            applyUrl: 'Link in bio',
            skills: ['Node.js', null, 'TypeScript', 'Node.js'],
            extraNote: 'ignored',
          }),
        }],
      },
    }],
  }));

  const parsed = await extract('dummy-key', 'Extract lead', [{ text: 'Hiring Backend Intern' }], leadSchema);
  assert.equal(parsed.company, '');
  assert.equal(parsed.role, 'Backend Intern');
  assert.equal(parsed.location, '');
  assert.equal(parsed.workMode, 'REMOTE');
  assert.equal(parsed.experienceLevel, 'INTERN');
  assert.equal(parsed.deadline, '');
  assert.equal(parsed.recruiterEmail, '');
  assert.equal(parsed.applyUrl, '');
  assert.deepEqual(parsed.skills, ['Node.js', 'TypeScript']);
});

test('extractFromUrl converts readable prose responses via structured JSON fallback and flags login walls clearly', async t => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    if (calls === 1) {
      return Response.json({
        candidates: [{
          finishReason: 'STOP',
          content: { parts: [{ text: 'Acme Corp is hiring a React Developer in Pune (Hybrid). Apply at https://acme.example/jobs.' }] },
          urlContextMetadata: {
            urlMetadata: [{ retrievedUrl: 'https://www.instagram.com/reel/GOOD123/', urlRetrievalStatus: 'URL_RETRIEVAL_STATUS_SUCCESS' }],
          },
        }],
      });
    }
    return Response.json({
      candidates: [{
        finishReason: 'STOP',
        content: {
          parts: [{
            text: JSON.stringify({
              company: 'Acme Corp',
              role: 'React Developer',
              location: 'Pune',
              workMode: 'HYBRID',
              experienceLevel: 'JUNIOR',
              summary: 'Build React interfaces.',
              compensation: '',
              experienceText: '',
              eligibility: '',
              deadline: '',
              recruiterEmail: '',
              applyUrl: 'https://acme.example/jobs',
              skills: ['React'],
            }),
          }],
        },
      }],
    });
  });

  const okLead = await extractFromUrl('dummy-key', 'Extract lead', 'https://www.instagram.com/reel/GOOD123/', undefined, leadSchema);
  assert.equal(okLead.company, 'Acme Corp');
  assert.equal(okLead.role, 'React Developer');
  assert.equal(okLead.workMode, 'HYBRID');
  assert.equal(okLead.applyUrl, 'https://acme.example/jobs');

  t.mock.method(globalThis, 'fetch', async () => Response.json({
    candidates: [{
      finishReason: 'STOP',
      content: { parts: [{ text: 'Cannot access this Instagram post because it requires login.' }] },
      urlContextMetadata: {
        urlMetadata: [{ retrievedUrl: 'https://www.instagram.com/reel/LOCKED/', urlRetrievalStatus: 'URL_RETRIEVAL_STATUS_ERROR' }],
      },
    }],
  }));

  await assert.rejects(
    () => extractFromUrl('dummy-key', 'Extract lead', 'https://www.instagram.com/reel/LOCKED/', undefined, leadSchema),
    /This post could not be read/,
  );
});

test('publicPost canonicalizes IG tracking links, handles apostrophes/nested divs/JSON captions, and extracts media URLs', () => {
  assert.equal(
    canonicalizePublicPostUrl('https://instagram.com/reels/XYZ999/?lqvp=abc123&cnvx=xyz&utm_source=ig_web'),
    'https://www.instagram.com/reel/XYZ999/',
  );

  const nestedHtml = `
    <html>
      <head>
        <meta property="og:description" content="420 likes - dev on Dec 8: &quot;We're hiring React &amp; Node engineers in Bengaluru!&quot;"/>
        <meta property="og:image" content="https://cdn.example.com/poster.jpg"/>
      </head>
      <body>
        <div class="Caption">
          <div class="CaptionUsername"><a href="#">@devjobs</a></div>
          We're hiring React &amp; Node engineers. Apply at https://devjobs.example/apply
          <div class="CaptionComments">View all comments</div>
        </div>
        <script>{"caption":{"created_at":1700000,"text":"Remote MERN Internships open now"},"video_url":"https:\\/\\/video.example.com\\/clip.mp4?token=1"}</script>
      </body>
    </html>
  `;
  const text = extractPostTextFromHtml(nestedHtml, 'https://www.instagram.com/reel/XYZ999/embed/captioned/');
  assert.match(text, /We're hiring React & Node engineers/);
  assert.match(text, /Remote MERN Internships open now/);

  const media = extractPostMediaFromHtml(nestedHtml);
  assert.equal(media.videoUrls[0], 'https://video.example.com/clip.mp4?token=1');
  assert.equal(media.imageUrls[0], 'https://cdn.example.com/poster.jpg');
});

test('extractFromUrl retries url_context with gemini-3.1-flash-lite if primary url_context cannot read', async t => {
  const seenModels = [];
  t.mock.method(globalThis, 'fetch', async url => {
    const u = String(url);
    seenModels.push(u);
    if (u.includes('gemini-3.1-flash-lite')) {
      return Response.json({
        candidates: [{
          finishReason: 'STOP',
          content: {
            parts: [{
              text: JSON.stringify({
                company: 'Stripe',
                role: 'Backend Intern',
                location: 'Bengaluru',
                workMode: 'HYBRID',
                experienceLevel: 'INTERN',
                summary: 'Build payment APIs.',
                compensation: '',
                experienceText: '',
                eligibility: '',
                deadline: '',
                recruiterEmail: '',
                applyUrl: 'https://stripe.com/jobs',
                skills: ['Go', 'TypeScript'],
              }),
            }],
          },
        }],
      });
    }
    return Response.json({
      candidates: [{
        finishReason: 'STOP',
        content: { parts: [{ text: 'Unable to access this Instagram Reel due to login.' }] },
        urlContextMetadata: {
          urlMetadata: [{ retrievedUrl: 'https://www.instagram.com/reel/FALLBACK/', urlRetrievalStatus: 'URL_RETRIEVAL_STATUS_ERROR' }],
        },
      }],
    });
  });

  const result = await extractFromUrl('dummy-key', 'Extract lead', 'https://www.instagram.com/reel/FALLBACK/', undefined, leadSchema);
  assert.equal(result.company, 'Stripe');
  assert.equal(result.role, 'Backend Intern');
  assert.ok(seenModels.some(u => u.includes('gemini-3.1-flash-lite')));
});

test('fetchPublicPostContent integrates yt-dlp captions/video and external l.instagram.com links cleanly', async t => {
  t.mock.method(globalThis, 'fetch', async url => {
    const u = String(url);
    if (u.includes('1.1.1.1/careers/role')) {
      return new Response('<html><head><title>Senior React Engineer - PayCo</title><meta name="description" content="Apply for React & TypeScript role. 18-24 LPA."/></head><body>Remote full-stack engineering role.</body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      });
    }
    return new Response('not found', { status: 404 });
  });

  const out = await fetchPublicPostContent('https://www.instagram.com/reel/Dgp7_kmvjIU/?lqvp=123', {
    includeMedia: true,
    enableYtDlp: true,
    ytDlpExtractor: async () => ({
      text: '@techcreator\n\nPayCo is hiring! Link: https://l.instagram.com/?u=https%3A%2F%2F1.1.1.1%2Fcareers%2Frole',
      thumbnailUrl: '',
      mediaPart: { inlineData: { mimeType: 'video/mp4', data: Buffer.from('00000018ftypmp42', 'ascii').toString('base64') } },
      outcome: 'ytdlp:ok(t=90,v=1)',
    }),
  });

  assert.equal(out.canonicalUrl, 'https://www.instagram.com/reel/Dgp7_kmvjIU/');
  assert.equal(out.mediaParts.length, 1);
  assert.match(out.text, /PayCo is hiring/);
  assert.match(out.text, /Senior React Engineer - PayCo/);
  assert.match(out.text, /18-24 LPA/);
});

test('isSharedPostUrl, pickBestExternalApplyUrl, and parseDuckDuckGoResults separate shared posts from real apply portals', () => {
  assert.equal(isSharedPostUrl('https://www.instagram.com/reel/ABC123/?igsh=1', 'https://www.instagram.com/reel/ABC123/'), true);
  assert.equal(isSharedPostUrl('https://www.linkedin.com/posts/alice_hiring-123', 'https://www.linkedin.com/posts/alice_hiring-123'), true);
  assert.equal(isSharedPostUrl('https://t.me/techjobs/99', 'https://t.me/techjobs/99'), true);
  assert.equal(isSharedPostUrl('https://www.linkedin.com/jobs/view/98765', 'https://www.instagram.com/reel/ABC123/'), false);
  assert.equal(isSharedPostUrl('https://boards.greenhouse.io/razorpay/jobs/42', 'https://www.instagram.com/reel/ABC123/'), false);

  const picked = pickBestExternalApplyUrl(
    'Post at https://www.instagram.com/reel/ABC123/ and bio https://linktr.ee/razorpay\nLinks on page:\n- Frontend Engineer: https://boards.greenhouse.io/razorpay/jobs/42',
    'https://www.instagram.com/reel/ABC123/',
  );
  assert.equal(picked, 'https://boards.greenhouse.io/razorpay/jobs/42');

  const ddgHtml = `
    <div class="result results_links results_links_deep web-result">
      <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.instagram.com%2Freel%2FXYZ%2F">IG Reel</a>
      <a class="result__snippet">Watch on Instagram</a>
    </div>
    <div class="result results_links results_links_deep web-result">
      <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fjobs.lever.co%2Frazorpay%2Fabc">Razorpay - Frontend Engineer</a>
      <a class="result__snippet">Apply now at Razorpay careers.</a>
    </div>
  `;
  const ddgParsed = parseDuckDuckGoResults(ddgHtml);
  assert.equal(ddgParsed.length, 1);
  assert.equal(ddgParsed[0].url, 'https://jobs.lever.co/razorpay/abc');
  assert.equal(ddgParsed[0].title, 'Razorpay - Frontend Engineer');
});

test('resolveApplyUrl drops shared post applyUrl and uses AI to map real application portal links', async t => {
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const bodyText = String((init && typeof init === 'object' && 'body' in init && init.body) || '');
    const pick = bodyText.includes('jobs.lever.co/razorpay/fe') ? 'https://jobs.lever.co/razorpay/fe' : '';
    return Response.json({
      candidates: [{
        finishReason: 'STOP',
        content: {
          parts: [{
            text: JSON.stringify({ applyUrl: pick, reason: pick ? 'Official Lever job posting' : 'No matching posting' }),
          }],
        },
      }],
    });
  });

  const resolved = await resolveApplyUrl({
    key: 'dummy-key',
    company: 'Razorpay',
    role: 'Frontend Engineer',
    location: 'Bengaluru',
    sourceUrl: 'https://www.instagram.com/reel/DgpmaiaSEXn/',
    sourceText: 'Razorpay is hiring Frontend Engineer in Bengaluru. Comment LINK for details.',
    extractedApplyUrl: 'https://www.instagram.com/reel/DgpmaiaSEXn/',
    findOpenMatch: async () => '',
    searchCandidates: async () => [
      { url: 'https://razorpay.com/blog/company-news', title: 'Razorpay Blog', snippet: 'Product updates' },
      { url: 'https://jobs.lever.co/razorpay/fe', title: 'Frontend Engineer - Razorpay', snippet: 'Apply now' },
    ],
  });
  assert.equal(resolved, 'https://jobs.lever.co/razorpay/fe');

  const unresolved = await resolveApplyUrl({
    key: 'dummy-key',
    company: 'UnknownStartup',
    role: 'Developer',
    sourceUrl: 'https://www.instagram.com/reel/NOPE/',
    extractedApplyUrl: 'https://www.instagram.com/reel/NOPE/',
    findOpenMatch: async () => '',
    searchCandidates: async () => [
      { url: 'https://example.com/random-news', title: 'Unrelated News', snippet: 'Nothing relevant' },
    ],
  });
  assert.equal(unresolved, '');

  const cleaned = jobDetails({
    rawSourceText: 'Razorpay hiring clip transcript and caption.',
    summary: null,
    compensation: null,
    experienceText: null,
    experienceLevel: 'MID',
    skills: ['React'],
    sourceType: 'INSTAGRAM_REEL',
    sourceUrl: 'https://www.instagram.com/reel/DgpmaiaSEXn/',
    applyUrl: 'https://www.instagram.com/reel/DgpmaiaSEXn/',
  });
  assert.equal(cleaned.applyUrl, '');
  assert.equal(cleaned.sharedContent, 'Razorpay hiring clip transcript and caption.');
});
