import { pathToFileURL } from 'node:url';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { env } from './config/env.js';
import { errorHandler } from './middleware/errorHandler.js';
import { cronRouter } from './routes/cron.js';
import { healthRouter } from './routes/health.js';

import { auth } from './routes/auth.js';
import { workspace } from './routes/workspace.js';
import { telegram } from './routes/telegram.js';
import { extensionProfile } from './routes/integrations.js';
import { prisma } from './lib/prisma.js';
import { handle } from './middleware/errorHandler.js';
export function createApp() {
  const app = express();

  app.use(helmet());
  app.use('/api', (_req, res, next) => {
    res.set('X-Robots-Tag', 'noindex, nofollow');
    next();
  });
  app.use('/api/telegram', telegram);
  app.use('/api/extension/profile', cors({ origin: /^chrome-extension:\/\/[a-p]{32}$/, methods: ['GET'], allowedHeaders: ['Authorization'] }));
  app.get('/api/extension/profile', extensionProfile);
  app.use(
    cors({
      origin: env.CORS_ORIGIN.split(',').map((o) => o.trim()),
      credentials: true,
    }),
  );
  app.use(['/api/auth', '/api/workspace'], (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) &&
        (req.headers['x-referfill-request'] !== '1' || (req.headers.origin && !env.CORS_ORIGIN.split(',').map(s => s.trim()).includes(req.headers.origin)))) {
      res.status(403).json({ error: 'Invalid request origin.' });
      return;
    }
    next();
  });
  app.use('/api/auth', express.json({ limit: '8kb' }), auth);
  app.use('/api/workspace', workspace);
  app.use(express.json({ limit: '4mb' }));

  app.get('/api/discovery', handle(async (req,res) => {
    const after = typeof req.query.after === 'string' ? req.query.after : '';
    res.json(await prisma.jobLead.findMany({ where: { ...(after ? {id: {gt: after}} : {}), ownerId: null, linkStatus: 'OPEN', OR: [{deadline: null},{deadline: {gt: new Date()}}] }, select: { id: true, role: true, company: true, location: true, attribution: true, sourceType: true, sourceUrl: true, applyUrl: true }, orderBy: { id: 'asc' }, take: 100 }));
  }));
  app.use('/api/health', healthRouter);
  app.use('/api/cron', cronRouter);

  app.use((_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  app.use(errorHandler);
  return app;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  createApp().listen(env.PORT, () => console.log('referFill API listening on port ' + env.PORT));
}
