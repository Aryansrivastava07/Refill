import { Router } from 'express';
import type { CronJobType } from '@prisma/client';
import { Prisma } from '@prisma/client';
import { requireCronSecret } from '../middleware/cronAuth.js';
import { handle, HttpError } from '../middleware/errorHandler.js';
import { boards, refreshBoard, refreshFreshIndiaBoards, verifyLinks } from '../lib/discovery.js';
import { prisma } from '../lib/prisma.js';
import { prepareQueues, wakeSnoozed } from '../lib/queue.js';
import { digests } from '../lib/telegram.js';
export const cronRouter = Router();
cronRouter.use(requireCronSecret);

async function run(jobType: CronJobType) {
  await prisma.cronRun.updateMany({ where: { jobType, status: 'RUNNING', startedAt: { lt: new Date(Date.now() - 6 * 3600000) } }, data: { runningKey: null, status: 'FAILED', finishedAt: new Date(), errorSummary: 'Run timed out.' } });
  let log;
  try { log = await prisma.cronRun.create({ data: { jobType, runningKey: jobType, status: 'RUNNING' } }); }
  catch (e) { if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new HttpError(409, 'Job already running.'); throw e; }
  let itemsProcessed = 0, itemsCreated = 0;
  const warnings: string[] = [];
  let fatal = false;
  try {
    await wakeSnoozed();
    if (jobType === 'NIGHTLY_CRAWL') {
      const enabledBoards = boards();
      const boardErrors: string[] = [];
      for (const board of enabledBoards) {
        try { const result = await refreshBoard(board); itemsProcessed += result.processed; itemsCreated += result.created; }
        catch (err) {
          console.warn('[cron:board]', board.key, err instanceof Error ? err.message : 'failed');
          boardErrors.push(board.key);
        }
      }
      if (enabledBoards.length > 0 && boardErrors.length === enabledBoards.length) fatal = true;
      if (boardErrors.length) warnings.push('Boards skipped: ' + boardErrors.join(', '));
      await verifyLinks();
      const failedDrafts = await prepareQueues();
      if (failedDrafts) warnings.push(failedDrafts + ' draft requests used fallback text');
      await prisma.telegramUpdate.deleteMany({ where: { claimedAt: { lt: new Date(Date.now() - 7 * 86400000) } } });
    } else {
      const result = await digests();
      itemsProcessed = result.processed; itemsCreated = result.created;
      if (result.failures) {
        warnings.push('Undelivered digests: ' + result.failures);
        if (result.processed > 0 && result.created === 0 && result.failures >= result.processed) fatal = true;
      }
    }
  } catch (err) {
    console.error('[cron:' + jobType + ']', err instanceof Error ? err.message : err);
    warnings.push(err instanceof Error ? err.message : 'Processing interrupted');
    fatal = true;
  }
  const status = fatal ? 'FAILED' : 'SUCCESS';
  const result = await prisma.cronRun.update({ where: { id: log.id }, data: { runningKey: null, status, finishedAt: new Date(), itemsProcessed, itemsCreated, errorSummary: warnings.join('; ').slice(0, 2000) || null } });
  return result;
}
for (const [path, type] of [['nightly-crawl','NIGHTLY_CRAWL'],['morning-digest','MORNING_DIGEST']] as const) {
  cronRouter.post('/' + path, handle(async (_req, res) => {
    const result = await run(type);
    res.status(result.status === 'SUCCESS' ? 200 : 502).json(result);
  }));
}
cronRouter.post('/fresh-crawl', handle(async (_req, res) => {
  const result = await refreshFreshIndiaBoards();
  res.json({ ok: true, ...result });
}));
