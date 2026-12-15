import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import express from 'express';
import { errorHandler } from '../dist/middleware/errorHandler.js';
import { leverFormUrl } from '../dist/lib/portalApplication.js';

test('recognizes a public Lever posting and discards tracking parameters', () => {
  const path = '/example/01234567-abcd-1234-abcd-012345678901';
  assert.equal(
    leverFormUrl('https://jobs.lever.co' + path + '?source=feed'),
    'https://jobs.lever.co' + path + '/apply',
  );
  assert.equal(leverFormUrl('https://example.org' + path), null);
});

test('Gmail application records the provider receipt only after acceptance', async (t) => {
  const item = {
    id: 'queue',
    status: 'PICKED',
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
  assert.equal(item.status, 'PICKED');
  accepted = true;
  assert.equal((await send()).status, 200);
  assert.equal(item.status, 'APPLIED');
  assert.equal(item.receipt.reference, 'receipt-1');
  assert.equal((await send()).status, 409);
  assert.equal(requests, 2);
});
