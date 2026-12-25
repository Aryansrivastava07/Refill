import { Router } from 'express';
import { Prisma } from '@prisma/client';
import { requireCronSecret } from '../middleware/cronAuth.js';
import { handle, HttpError } from '../middleware/errorHandler.js';
import { prisma } from '../lib/prisma.js';
import { wakeSnoozed } from '../lib/queue.js';
import { matchAlerts } from '../lib/matchAlerts.js';
import { pushDigests, pushFollowUps } from '../lib/push.js';
import { digests } from '../lib/telegram.js';
export const cronRouter = Router();
cronRouter.use(requireCronSecret);

for (const deprecatedPath of ['/nightly-crawl', '/fresh-crawl']) {
  cronRouter.post(deprecatedPath, (_req, res) => {
    res.status(410).json({
      error: 'Job crawling has moved to the dedicated Python worker (`python -m worker.cli crawl`) via .github/workflows/scheduler.yml.',
    });
  });
}

cronRouter.post('/match-alerts', handle(async (_req, res) => {
  res.json(await matchAlerts());
}));

cronRouter.post('/morning-digest', handle(async (_req, res) => {
  await prisma.cronRun.updateMany({ where: { jobType: 'MORNING_DIGEST', status: 'RUNNING', startedAt: { lt: new Date(Date.now() - 6 * 3600000) } }, data: { runningKey: null, status: 'FAILED', finishedAt: new Date(), errorSummary: 'Run timed out.' } });
  let log;
  try {
    log = await prisma.cronRun.create({ data: { jobType: 'MORNING_DIGEST', runningKey: 'MORNING_DIGEST', status: 'RUNNING' } });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new HttpError(409, 'Job already running.');
    throw e;
  }

  let itemsProcessed = 0;
  let itemsCreated = 0;
  const warnings: string[] = [];
  let fatal = false;
  try {
    await wakeSnoozed();
    await matchAlerts().catch(() => warnings.push('Match alerts unavailable'));
    const now = new Date();
    await pushFollowUps(now).catch(() => warnings.push('Follow-up alerts unavailable'));
    const results = await Promise.allSettled([digests(now), pushDigests(now)]);
    results.forEach((channel, index) => {
      const name = index === 0 ? 'Telegram' : 'Web Push';
      if (channel.status === 'rejected') {
        warnings.push(name + ' digest processing failed');
        fatal = true;
        return;
      }
      const result = channel.value;
      itemsProcessed += result.processed;
      itemsCreated += result.created;
      if (result.failures) {
        warnings.push(name + ' delivery failures: ' + result.failures);
        if (result.created === 0 && result.failures >= result.processed) fatal = true;
      }
    });
  } catch (err) {
    console.error('[cron:MORNING_DIGEST]', err instanceof Error ? err.message : err);
    warnings.push(err instanceof Error ? err.message : 'Processing interrupted');
    fatal = true;
  }

  const status = fatal ? 'FAILED' : 'SUCCESS';
  const updated = await prisma.cronRun.update({
    where: { id: log.id },
    data: { runningKey: null, status, finishedAt: new Date(), itemsProcessed, itemsCreated, errorSummary: warnings.join('; ').slice(0, 2000) || null },
  });
  res.status(updated.status === 'SUCCESS' ? 200 : 502).json(updated);
}));
