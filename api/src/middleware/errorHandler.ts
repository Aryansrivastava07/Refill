import { Prisma } from '@prisma/client';
import type { RequestHandler, ErrorRequestHandler } from 'express';
import { ZodError } from 'zod';

export class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export const handle = (fn: RequestHandler): RequestHandler =>
  (req, res, next) => { Promise.resolve(fn(req, res, next)).catch(next); };

export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof HttpError) res.status(err.status).json({ error: err.message });
  else if (err instanceof ZodError) res.status(400).json({ error: 'Check your input. ' + err.issues.map(i => i.path.join('.') + ' ' + i.message).join('. ') });
  else if (err?.type === 'entity.too.large') res.status(413).json({ error: 'The upload exceeds the size limit.' });
  else if (err?.type === 'entity.parse.failed') res.status(400).json({ error: 'Invalid JSON request.' });
  else if (err instanceof Prisma.PrismaClientInitializationError || ['P1001', 'P1002', 'P2021'].includes(err?.code)) res.status(503).json({ error: 'Account storage is unavailable. Try again later.' });
  else {
    console.error('[api:error]', err?.name ?? 'Unknown error');
    res.status(500).json({ error: 'Unable to complete this request.' });
  }
};
