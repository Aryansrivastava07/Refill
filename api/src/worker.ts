import { setTimeout as delay } from 'node:timers/promises';
import { env } from './config/env.js';
import { prisma } from './lib/prisma.js';

// Local alternative to the hosted Telegram webhook and GitHub scheduler.
const api = 'http://127.0.0.1:' + env.PORT + '/api';

async function pollTelegram() {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_WEBHOOK_SECRET) {
    console.info('Telegram polling requires the bot token and webhook secret.');
    return;
  }
  let offset = 0;
  let ready = false;
  for (;;) {
    try {
      const response = await fetch('https://api.telegram.org/bot' + env.TELEGRAM_BOT_TOKEN + '/getUpdates', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ offset, timeout: ready ? 25 : 0, allowed_updates: ['message'] }),
        signal: AbortSignal.timeout(40000),
      });
      if (!response.ok) throw new Error('getUpdates returned HTTP ' + response.status);
      const { result } = await response.json() as { result: { update_id: number }[] };
      if (!ready) console.info('Telegram polling connected.');
      ready = true;
      for (const event of result) {
        const applied = await fetch(api + '/telegram/webhook', {
          method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': env.TELEGRAM_WEBHOOK_SECRET },
          body: JSON.stringify(event), signal: AbortSignal.timeout(300000),
        });
        await applied.body?.cancel();
        if (!applied.ok) throw new Error('Local Telegram handler returned HTTP ' + applied.status);
        offset = event.update_id + 1;
      }
    } catch (error) {
      console.error('Telegram polling will retry.', error instanceof Error ? error.message : '');
      await delay(5000);
    }
  }
}

async function schedule(job: 'nightly-crawl' | 'morning-digest') {
  const nightly = job === 'nightly-crawl';
  for (;;) {
    try {
      const now = Date.now();
      const period = nightly ? 86400000 : 900000;
      const at = nightly ? (17 * 60 + 30) * 60000 : 0;
      const since = new Date(Math.floor((now - at) / period) * period + at);
      const ran = await prisma.cronRun.findFirst({ where: { jobType: nightly ? 'NIGHTLY_CRAWL' : 'MORNING_DIGEST', startedAt: { gte: since } }, select: { id: true } });
      if (!ran) {
        const result = await fetch(api + '/cron/' + job, { method: 'POST', headers: { 'X-Cron-Secret': env.CRON_SECRET }, signal: AbortSignal.timeout(10800000) });
        console.info(job, 'HTTP', result.status);
        await result.body?.cancel();
      }
    } catch { console.error('Could not check the local schedule for', job); }
    await delay(60000);
  }
}

await Promise.all([pollTelegram(), schedule('nightly-crawl'), schedule('morning-digest')]);
