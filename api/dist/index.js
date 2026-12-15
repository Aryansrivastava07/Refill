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
import { classifyJobRegion } from './lib/indiaPreference.js';
import { jobDetails } from './lib/jobDetails.js';
import { excludedFromDiscovery } from './lib/cataloguePolicy.js';
import { naturalLanguageJobSearch } from './lib/nlSearch.js';
import { findReferralContacts } from './lib/referralFinder.js';
import { claimTelegramTransport, effectiveWebhookOrigin } from './lib/telegram.js';
import { handle } from './middleware/errorHandler.js';
export function createApp() {
    const app = express();
    if (process.env.RENDER === 'true')
        app.set('trust proxy', 1);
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
    app.use(cors({
        origin: allowedOrigins,
        credentials: true,
    }));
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
    app.get('/api/discovery', handle(async (req, res) => {
        const querySchema = z.object({
            after: z.string().max(128).optional(),
            experienceLevel: z.enum(['INTERN', 'FRESHER', 'JUNIOR', 'MID', 'SENIOR', 'STAFF']).optional(),
            minExp: z.coerce.number().min(0).max(50).optional(),
            maxExp: z.coerce.number().min(0).max(50).optional(),
            indiaOnly: z.enum(['true', 'false', '1', '0']).optional(),
            workMode: z.enum(['REMOTE', 'HYBRID', 'ONSITE', 'UNKNOWN']).optional(),
            source: z.string().trim().max(80).optional(),
        });
        const q = querySchema.parse(req.query);
        const indiaOnly = q.indiaOnly !== 'false' && q.indiaOnly !== '0';
        const andClauses = [
            { OR: [{ deadline: null }, { deadline: { gt: new Date() } }] },
        ];
        if (q.minExp !== undefined) {
            andClauses.push({ OR: [{ maxYearsExp: null }, { maxYearsExp: { gte: q.minExp } }] });
        }
        if (q.maxExp !== undefined) {
            andClauses.push({ OR: [{ minYearsExp: null }, { minYearsExp: { lte: q.maxExp } }] });
        }
        if (q.source) {
            andClauses.push({
                OR: [
                    { attribution: { contains: q.source, mode: 'insensitive' } },
                    { boardKey: { contains: q.source, mode: 'insensitive' } },
                    { sourceChannel: { contains: q.source, mode: 'insensitive' } },
                ],
            });
        }
        const loadBatch = (after) => prisma.jobLead.findMany({
            where: {
                ownerId: null,
                discoveryExcluded: false,
                linkStatus: 'OPEN',
                AND: andClauses,
                ...(indiaOnly ? { isIndiaEligible: true } : {}),
                ...(q.experienceLevel ? { experienceLevel: q.experienceLevel } : {}),
                ...(q.workMode ? { workMode: q.workMode } : {}),
            },
            select: {
                rawSourceText: true, summary: true, experienceText: true, compensation: true, skills: true, experienceLevel: true,
                normalizedRole: true, minYearsExp: true, maxYearsExp: true, salaryMinLpa: true, salaryMaxLpa: true,
                id: true, role: true, company: true, location: true, attribution: true, boardKey: true, sourceType: true, sourceUrl: true, applyUrl: true, eligibility: true,
            },
            orderBy: [{ postedAt: 'desc' }, { scrapedAt: 'desc' }, { id: 'asc' }],
            take: 100,
            ...(after ? { cursor: { id: after }, skip: 1 } : {}),
        });
        const page = [];
        let cursor = q.after;
        while (page.length < 100) {
            const batch = await loadBatch(cursor);
            for (const job of batch) {
                if (excludedFromDiscovery(job.role) || (indiaOnly && classifyJobRegion(job) === 'FOREIGN'))
                    continue;
                page.push(job);
                if (page.length === 100)
                    break;
            }
            if (batch.length < 100)
                break;
            cursor = batch[batch.length - 1].id;
        }
        res.json(page.map(jobDetails));
    }));
    app.post('/api/discovery/search', searchLimit, handle(async (req, res) => {
        const { query, forceWeb } = z.object({
            query: z.string().trim().min(2).max(300),
            forceWeb: z.boolean().optional(),
        }).strict().parse(req.body);
        const geminiKey = env.ENABLE_DISCOVERY_LLM && forceWeb ? await optionalGeminiKey(req) : '';
        res.json(await naturalLanguageJobSearch({ query, forceWeb, geminiKey }));
    }));
    app.post('/api/discovery/referrals', searchLimit, handle(async (req, res) => {
        const body = z.object({
            company: z.string().trim().min(1).max(120),
            role: z.string().trim().min(1).max(160),
            location: z.string().trim().max(120).optional(),
            refresh: z.boolean().optional(),
        }).strict().parse(req.body);
        const geminiKey = await optionalGeminiKey(req);
        res.json(await findReferralContacts({ ...body, geminiKey }));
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
export function keepAliveTarget(cfg = env) {
    if (cfg.NODE_ENV !== 'production' || !cfg.KEEP_ALIVE_ENABLED)
        return null;
    const origin = effectiveWebhookOrigin(cfg);
    return origin ? origin + '/healthz' : null;
}
function startKeepAlive(intervalMs = 14 * 60 * 1000) {
    const url = keepAliveTarget();
    if (!url)
        return null;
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
