import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { unzipSync } from 'fflate';

test('the downloadable extension exactly matches the runtime files and runs on demand', () => {
  const files = unzipSync(readFileSync(new URL('../../web/dist/refill-extension.zip', import.meta.url)));
  assert.deepEqual(Object.keys(files).sort(), ['background.js', 'content.js', 'manifest.json', 'popup.html', 'popup.js']);
  for (const [name, bytes] of Object.entries(files)) {
    assert.deepEqual(Buffer.from(bytes), readFileSync(new URL('../../extension/' + name, import.meta.url)));
  }
  const manifest = JSON.parse(Buffer.from(files['manifest.json']).toString());
  assert.ok(manifest.permissions.includes('activeTab'));
  assert.equal(manifest.content_scripts, undefined);
  assert.equal(manifest.host_permissions, undefined);
});

test('pairing is single-use, sends only contact details and supports immediate revocation', async t => {
  let stored = null;
  const user = { id: 'test-id', profile: { id: 'test-profile' } };
  const fields = { fullName: 'Test Candidate', email: 'test@example.invalid', phone: '', location: '', linkedinUrl: '', githubUrl: '', portfolioUrl: '' };
  globalThis.prisma = {
    user: {
      findUniqueOrThrow: async () => ({ ...user, extensionTokenHash: stored }),
      findUnique: async ({ where }) => where.extensionTokenHash === stored ? user : null,
      update: async ({ data }) => { stored = data.extensionTokenHash; },
      updateMany: async ({ where, data }) => {
        if (where.extensionTokenHash && where.extensionTokenHash !== stored) return { count: 0 };
        stored = data.extensionTokenHash;
        return { count: 1 };
      },
    },
    session: { findUnique: async () => ({ user, expiresAt: new Date(Date.now() + 60000) }) },
    candidateProfile: { findUnique: async ({ where, select }) => {
      assert.equal(where.userId, user.id);
      assert.deepEqual(Object.keys(select).sort(), Object.keys(fields).sort());
      return fields;
    } },
  };
  t.after(() => { delete globalThis.prisma; });
  const { createApp } = await import('../dist/index.js');
  const server = createApp().listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/api/';
  const workspace = method => fetch(base + 'workspace/integrations/extension', {
    method, headers: { 'X-Refill-Request': '1', Cookie: 'refill_session=' + 'a'.repeat(64) },
  });
  const origin = 'chrome-extension://' + 'a'.repeat(32);
  const pair = code => fetch(base + 'extension/pair', {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ code }),
  });
  const profile = (token, from = origin) => fetch(base + 'extension/profile', { headers: { Origin: from, Authorization: 'Bearer ' + token } });
  assert.equal((await fetch(base + 'workspace/integrations/extension')).status, 401);
  assert.equal((await profile('b'.repeat(64))).status, 401);
  const { code } = await (await workspace('POST')).json();
  assert.equal(stored.includes(code), false);
  const result = await pair(code);
  assert.equal(result.headers.get('Access-Control-Allow-Origin'), origin);
  const { token } = await result.json();
  assert.equal((await pair(code)).status, 401);
  assert.equal(stored.includes(token), false);
  assert.equal((await profile(token, 'https://example.invalid')).status, 403);
  assert.deepEqual(await (await profile(token)).json(), fields);
  const replacement = await (await workspace('POST')).json();
  assert.equal((await profile(token)).status, 401);
  const next = await (await pair(replacement.code)).json();
  assert.equal((await workspace('DELETE')).status, 204);
  assert.equal((await profile(next.token)).status, 401);
});
