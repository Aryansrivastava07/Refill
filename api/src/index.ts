import { pathToFileURL } from 'node:url';
import cors from 'cors';
import express from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import { z } from 'zod';
import { env } from './config/env.js';
import { errorHandler } from './middleware/errorHandler.js';
import { cronRouter } from './routes/cron.js';
import { healthRouter } from './routes/health.js';

import { auth, optionalGeminiKey } from './routes/auth.js';
import { workspace } from './routes/workspace.js';
import { handleTelegramUpdate, telegram } from './routes/telegram.js';
import { extensionAiLimit, extensionAnswerQuestion, extensionProfile } from './routes/integrations.js';
import { prisma } from './lib/prisma.js';
import { maybeRefreshStaleIndiaBoards } from './lib/discovery.js';
import { classifyJobRegion, selectIndiaPreferredMix } from './lib/indiaPreference.js';
import { jobDetails } from './lib/jobDetails.js';
import { naturalLanguageJobSearch } from './lib/nlSearch.js';
import { claimTelegramTransport, effectiveWebhookOrigin } from './lib/telegram.js';
import { handle } from './middleware/errorHandler.js';
export function createApp() {
  const app = express();
  const allowedOrigins = env.CORS_ORIGIN.split(',').map(origin => origin.trim().replace(/\/$/, ''));

  app.use(helmet());
  app.use('/api', (_req, res, next) => {
    res.set('X-Robots-Tag', 'noindex, nofollow');
    next();
  });
  app.use('/api/telegram', telegram);
  app.use('/api/extension', cors({ origin: /^chrome-extension:\/\/[a-p]{32}$/, methods: ['GET', 'POST', 'OPTIONS'], allowedHeaders: ['Authorization', 'Content-Type'] }));
  app.get('/api/extension/profile', extensionProfile);
  app.post('/api/extension/answer-question', express.json({ limit: '24kb' }), extensionAiLimit, extensionAnswerQuestion);
  app.use(
    cors({
      origin: allowedOrigins,
      credentials: true,
    }),
  );
  app.use(['/api/auth', '/api/workspace'], (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) &&
        (req.headers['x-refill-request'] !== '1' || (req.headers.origin && !allowedOrigins.includes(req.headers.origin)))) {
      res.status(403).json({ error: 'Invalid request origin.' });
      return;
    }
    next();
  });
  app.use('/api/auth', express.json({ limit: '8kb' }), auth);
  app.use('/api/workspace', workspace);
  app.use(express.json({ limit: '4mb' }));

  const searchLimit = rateLimit({
    windowMs: 60_000,
    limit: 15,
    validate: { xForwardedForHeader: false },
    message: { error: 'Please wait a minute before running another web search.' },
  });

  app.get('/api/discovery', handle(async (req,res) => {
    void maybeRefreshStaleIndiaBoards();
    const after = typeof req.query.after === 'string' ? req.query.after : '';
    const jobs = await prisma.jobLead.findMany({
      where: { ownerId: null, linkStatus: 'OPEN', OR: [{ deadline: null }, { deadline: { gt: new Date() } }] },
      select: {
        rawSourceText: true, summary: true, experienceText: true, compensation: true, skills: true, experienceLevel: true,
        id: true, role: true, company: true, location: true, attribution: true, boardKey: true, sourceType: true, sourceUrl: true, applyUrl: true, eligibility: true,
      },
      orderBy: [{ scrapedAt: 'desc' }, { createdAt: 'desc' }, { id: 'asc' }],
      take: 600,
    });
    const prioritized = selectIndiaPreferredMix(
      jobs,
      j => classifyJobRegion(j),
      { limit: 600, targetIndiaRatio: env.INDIA_PREFERENCE_RATIO, allowGlobalFallbackWhenEmpty: true },
    );
    const afterIndex = after ? prioritized.findIndex(j => j.id === after) : -1;
    const page = afterIndex >= 0
      ? prioritized.slice(afterIndex + 1, afterIndex + 101)
      : after
        ? []
        : prioritized.slice(0, 100);
    res.json(page.map(jobDetails));
  }));
  app.post('/api/discovery/search', searchLimit, handle(async (req, res) => {
    const { query, forceWeb } = z.object({
      query: z.string().trim().min(2).max(300),
      forceWeb: z.boolean().optional(),
    }).strict().parse(req.body);
    const geminiKey = await optionalGeminiKey(req);
    res.json(await naturalLanguageJobSearch({ query, forceWeb, geminiKey }));
  }));
  app.get(['/', '/healthz'], (_req, res) => {
    res.status(200).json({ ok: true, service: 'refill-api', version: '2.0.0' });
  });
  app.use('/api/health', healthRouter);
  app.use('/api/cron', cronRouter);

  app.use((_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  app.use(errorHandler);
  return app;
}

export function keepAliveTarget(cfg: Pick<typeof env, 'NODE_ENV' | 'KEEP_ALIVE_ENABLED' | 'TELEGRAM_WEBHOOK_URL' | 'RENDER_EXTERNAL_URL'> = env): string | null {
  if (cfg.NODE_ENV !== 'production' || !cfg.KEEP_ALIVE_ENABLED) return null;
  const origin = effectiveWebhookOrigin(cfg);
  return origin ? origin + '/healthz' : null;
}

function startKeepAlive(intervalMs = 14 * 60 * 1000) {
  const url = keepAliveTarget();
  if (!url) return null;
  console.log('[keepalive] Self-ping active every 14m ->', url);
  const timer = setInterval(() => {
    void fetch(url, { method: 'GET', signal: AbortSignal.timeout(10000) })
      .then(res => res.body?.cancel())
      .catch(err => console.warn('[keepalive]', err instanceof Error ? err.message : 'ping failed'));
  }, intervalMs);
  timer.unref();
  return timer;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  createApp().listen(env.PORT, '0.0.0.0', () => {
    console.log('Refill API listening on port ' + env.PORT);
    void claimTelegramTransport(handleTelegramUpdate);
    startKeepAlive();
  });
}
