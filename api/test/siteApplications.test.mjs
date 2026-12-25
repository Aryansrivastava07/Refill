import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import express from 'express';
import { errorHandler } from '../dist/middleware/errorHandler.js';
import { leverFormUrl } from '../dist/lib/portalApplication.js';
import { greenhouseBoard } from '../dist/lib/greenhouseApplication.js';

test('recognizes a public Lever posting and discards tracking parameters', () => {
  const path = '/example/01234567-abcd-1234-abcd-012345678901';
  assert.equal(
    leverFormUrl('https://jobs.lever.co' + path + '?source=feed'),
    'https://jobs.lever.co' + path + '/apply',
  );
  assert.equal(leverFormUrl('https://example.org' + path), null);
});

test('greenhouseBoard checks employer keys across standard and EU Greenhouse origins', (t) => {
  const prev = process.env.GREENHOUSE_BOARD_KEYS;
  t.after(() => {
    if (prev === undefined) delete process.env.GREENHOUSE_BOARD_KEYS;
    else process.env.GREENHOUSE_BOARD_KEYS = prev;
  });
  process.env.GREENHOUSE_BOARD_KEYS = JSON.stringify({ acme: 'secret-key' });
  assert.equal(greenhouseBoard('https://job-boards.greenhouse.io/gitlab/jobs/8930224002'), null);
  assert.deepEqual(greenhouseBoard('https://job-boards.eu.greenhouse.io/acme/jobs/12345'), {
    endpoint: 'https://boards-api.greenhouse.io/v1/boards/acme/jobs/12345',
    key: 'secret-key',
  });
});

test('Gmail application records the provider receipt only after acceptance', async (t) => {
  const item = {
    id: 'queue',
    status: 'QUEUED',
    emailDispatch: null,
    jobLead: {
      company: 'Fixture',
      role: 'Developer',
      linkStatus: 'OPEN',
      recruiterEmail: 'recipient@example.invalid',
    },
  };
  globalThis.prisma = {
    queueItem: {
      findUnique: async () => item,
      updateMany: async ({ data }) => {
        Object.assign(item, data);
        return { count: 1 };
      },
      update: async ({ data }) => Object.assign(item, data),
    },
    applicationResume: { findUnique: async () => ({ content: Buffer.from('%PDF-fixture') }) },
  };
  const { applications } = await import('../dist/routes/applications.js');
  t.after(() => {
    delete globalThis.prisma;
  });
  const fetchLocal = globalThis.fetch;
  let accepted = false;
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send');
    requests++;
    const mime = Buffer.from(JSON.parse(options.body).raw, 'base64url').toString();
    assert.match(mime, /To: recipient@example.invalid/);
    assert.match(mime, /Content-Type: application\/pdf/);
    assert.ok(mime.includes(Buffer.from('%PDF-fixture').toString('base64')));
    return Response.json(accepted ? { id: 'receipt-1' } : {}, { status: accepted ? 200 : 401 });
  });
  const app = express();
  app.use((_req, res, next) => {
    res.locals.user = { id: 'fixture' };
    next();
  });
  app.use(applications);
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const send = () =>
    fetchLocal('http://127.0.0.1:' + server.address().port + '/leads/fixture/submit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        channel: 'gmail',
        slot: 1,
        token: 'test',
        subject: 'Application',
        message: 'Please find my resume attached.',
      }),
    });
  assert.equal((await send()).status, 502);
  assert.equal(item.emailDispatch, null);
  assert.equal(item.status, 'QUEUED');
  accepted = true;
  assert.equal((await send()).status, 200);
  assert.equal(item.status, 'APPLIED');
  assert.equal(item.receipt.reference, 'receipt-1');
  assert.equal((await send()).status, 409);
  assert.equal(requests, 2);
});

test('generateOutreachDraftWithMeta falls back from Gemini to Groq/lightweight and then smart profile template', async () => {
  const { generateOutreachDraftWithMeta } = await import('../dist/lib/queue.js');
  const profile = {
    fullName: 'Aryan Srivastava',
    experienceLevel: 'MID',
    yearsOfExperience: 3,
    skills: ['TypeScript', 'React', 'Node.js', 'PostgreSQL'],
    targetRoles: ['Full Stack Engineer'],
    parsedJson: { projects: ['Built Referfill AI application pipeline'] },
  };
  const job = {
    company: 'Acme Labs',
    role: 'Full Stack Software Engineer',
    skills: ['TypeScript', 'React', 'PostgreSQL'],
    rawSourceText: 'Build high-throughput web apps in TypeScript and React.',
  };

  const groqUsed = await generateOutreachDraftWithMeta({
    rewrite: { kind: 'referral', body: 'Would you refer me?' },
    geminiKey: 'bad-key',
    candidateName: 'Aryan Srivastava',
    profile,
    job,
    deps: {
      runGemini: async () => { throw new Error('Gemini quota reached'); },
      runFallback: async ({ userPrompt, systemPrompt }) => {
        assert.deepEqual(JSON.parse(userPrompt).rewrite, { kind: 'referral', body: 'Would you refer me?' });
        assert.match(systemPrompt, /Rewrite the selected draft/);
        return {
          provider: 'groq',
          modelUsed: 'llama-3.1-8b-instant (groq)',
          data: {
            coldEmailSubject: 'Full Stack Engineer — TypeScript & React (3+ yrs)',
            coldEmailBody: 'Hi Acme Labs team,\n\nI built Referfill AI using TypeScript, React, and PostgreSQL...',
            referralDmBody: 'Hi! Would love to connect about the Full Stack Software Engineer role at Acme Labs.',
          },
        };
      },
    },
  });
  assert.equal(groqUsed.provider, 'groq');
  assert.match(groqUsed.coldEmailSubject, /TypeScript/);

  const profileFallback = await generateOutreachDraftWithMeta({
    geminiKey: '',
    candidateName: 'Aryan Srivastava',
    profile,
    job,
    deps: {
      runFallback: async () => { throw new Error('No fallback provider'); },
    },
  });
  assert.equal(profileFallback.provider, 'profile');
  assert.match(profileFallback.coldEmailBody, /TypeScript, React, PostgreSQL/);
  assert.match(profileFallback.coldEmailBody, /Referfill AI/);
});
