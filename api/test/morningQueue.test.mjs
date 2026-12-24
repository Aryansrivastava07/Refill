import assert from 'node:assert/strict';
import test from 'node:test';
import { eligibleQueueItems, morningSelection } from '../dist/lib/morningQueue.js';
import { keepAliveTarget } from '../dist/index.js';
import { effectiveWebhookOrigin, effectiveWebhookSecret, isTelegramPollingEnabled } from '../dist/lib/telegram.js';

test('morning selection keeps six curated matches and every capture in rank order', () => {
  const rows = Array.from({ length: 11 }, (_, i) => ({
    id: i, jobLead: { ownerId: [0, 3, 10].includes(i) ? 'candidate' : null },
  }));
  assert.deepEqual(morningSelection(rows).map(row => row.id), [0, 1, 2, 3, 4, 5, 6, 7, 10]);
  assert.equal(rows.length, 11);
});

test('morning eligibility reads queued leads regardless of their formerly stored score', () => {
  const where = eligibleQueueItems('user-1', new Date());
  assert.equal(where.status, 'QUEUED');
  assert.equal(where.userId, 'user-1');
  assert.equal(where.OR, undefined);
});

test('telegram webhook origin and deterministic secret fall back cleanly to RENDER_EXTERNAL_URL', () => {
  const origin = effectiveWebhookOrigin({ TELEGRAM_WEBHOOK_URL: '', RENDER_EXTERNAL_URL: 'https://refill-api.onrender.com/' });
  assert.equal(origin, 'https://refill-api.onrender.com');

  const secret = effectiveWebhookSecret({
    TELEGRAM_WEBHOOK_SECRET: '',
    TELEGRAM_BOT_TOKEN: '123456:token',
    ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  });
  assert.equal(secret.length, 32);
  assert.equal(
    isTelegramPollingEnabled({
      TELEGRAM_BOT_TOKEN: '123456:token',
      TELEGRAM_WEBHOOK_URL: '',
      RENDER_EXTERNAL_URL: 'https://refill-api.onrender.com',
      TELEGRAM_WEBHOOK_SECRET: '',
      ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      TELEGRAM_POLLING: undefined,
    }),
    false,
  );
  assert.equal(
    isTelegramPollingEnabled({
      TELEGRAM_BOT_TOKEN: '123456:token',
      TELEGRAM_WEBHOOK_URL: '',
      RENDER_EXTERNAL_URL: '',
      TELEGRAM_WEBHOOK_SECRET: '',
      ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      TELEGRAM_POLLING: false,
    }),
    false,
  );
  assert.equal(
    keepAliveTarget({
      NODE_ENV: 'production',
      KEEP_ALIVE_ENABLED: true,
      TELEGRAM_WEBHOOK_URL: '',
      RENDER_EXTERNAL_URL: 'https://refill.onrender.com/',
    }),
    'https://refill.onrender.com/healthz',
  );
  assert.equal(
    keepAliveTarget({
      NODE_ENV: 'development',
      KEEP_ALIVE_ENABLED: true,
      TELEGRAM_WEBHOOK_URL: 'https://refill.onrender.com',
      RENDER_EXTERNAL_URL: '',
    }),
    null,
  );
});
