import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { env } from '../config/env.js';

/**
 * Verifies the `X-Cron-Secret` header in constant time so GitHub Actions
 * can trigger cron webhooks reliably without in-process timers.
 */
export function requireCronSecret(req: Request, res: Response, next: NextFunction): void {
  const provided = req.header('x-cron-secret') ?? '';
  const expected = env.CRON_SECRET;

  const providedBuf = Buffer.from(provided, 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');

  if (
    providedBuf.length === 0 ||
    providedBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(providedBuf, expectedBuf)
  ) {
    res.status(401).json({ error: 'Unauthorized cron trigger' });
    return;
  }

  next();
}
