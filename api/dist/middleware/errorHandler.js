import { Prisma } from '@prisma/client';
import { ZodError } from 'zod';
export class HttpError extends Error {
    status;
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}
export const handle = (fn) => (req, res, next) => { Promise.resolve(fn(req, res, next)).catch(next); };
export const errorHandler = (err, _req, res, _next) => {
    if (err instanceof Prisma.PrismaClientKnownRequestError) {
        console.error('[api:database]', err.code, _req.method, _req.route?.path ?? 'request');
        if (['P2021', 'P2022'].includes(err.code)) {
            res.status(503).json({ error: 'The database schema needs an update. Apply pending migrations.' });
            return;
        }
    }
    if (err instanceof HttpError)
        res.status(err.status).json({ error: err.message });
    else if (err instanceof ZodError)
        res.status(400).json({ error: 'Check your input. ' + err.issues.map(i => i.path.join('.') + ' ' + i.message).join('. ') });
    else if (err?.type === 'entity.too.large')
        res.status(413).json({ error: 'The upload exceeds the size limit.' });
    else if (err?.type === 'entity.parse.failed')
        res.status(400).json({ error: 'Invalid JSON request.' });
    else if (err instanceof Prisma.PrismaClientInitializationError ||
        err instanceof Prisma.PrismaClientValidationError ||
        err instanceof Prisma.PrismaClientUnknownRequestError ||
        ['P1001', 'P1002', 'P2021', 'P2024'].includes(err?.code)) {
        console.error('[api:prisma]', err?.name ?? 'PrismaError', err?.message ?? '');
        res.status(503).json({ error: 'Account storage is unavailable. Try again later.' });
    }
    else {
        console.error('[api:error]', err?.name ?? 'Unknown error', err?.message ?? '', err?.stack ?? '');
        res.status(500).json({ error: 'Unable to complete this request.' });
    }
};
