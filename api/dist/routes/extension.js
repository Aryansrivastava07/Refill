import { createHash, randomBytes } from 'node:crypto';
import cors from 'cors';
import express, { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { answerApplicationQuestion } from '../lib/applyAssistant.js';
import { handle, HttpError } from '../middleware/errorHandler.js';
const secret = () => randomBytes(32).toString('hex');
const hash = (value) => createHash('sha256').update(value).digest('hex');
const pending = (code) => 'pair:' + code.split('.')[0] + ':' + hash(code);
const paired = (token) => 'desktop:' + hash(token);
// This router inherits the normal workspace session and request-origin checks.
export const extensionSettings = Router();
extensionSettings.get('/', handle(async (_req, res) => {
    const user = await prisma.user.findUniqueOrThrow({
        where: { id: res.locals.user.id },
        select: { extensionTokenHash: true, profile: { select: { id: true } } },
    });
    const value = user.extensionTokenHash ?? '';
    res.json({
        hasProfile: Boolean(user.profile),
        connected: value.startsWith('desktop:'),
        pending: value.startsWith('pair:') && Number(value.split(':')[1]) > Date.now(),
    });
}));
extensionSettings.post('/', handle(async (_req, res) => {
    const expiresAt = Date.now() + 300_000;
    const code = expiresAt + '.' + secret();
    const result = await prisma.user.updateMany({
        where: { id: res.locals.user.id, profile: { isNot: null } },
        data: { extensionTokenHash: pending(code) },
    });
    if (!result.count)
        throw new HttpError(409, 'Save a profile before connecting the extension.');
    res.json({ code, expiresAt });
}));
extensionSettings.delete('/', handle(async (_req, res) => {
    await prisma.user.update({ where: { id: res.locals.user.id }, data: { extensionTokenHash: null } });
    res.sendStatus(204);
}));
// The extension has its own credential. Never use a website cookie here.
export const extension = Router();
extension.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (req.headers.origin && !/^chrome-extension:\/\/[a-p]{32}$/.test(req.headers.origin)) {
        throw new HttpError(403, 'Use the Refill Chrome extension.');
    }
    next();
});
extension.use(cors({ origin: /^chrome-extension:\/\/[a-p]{32}$/, methods: ['GET', 'POST', 'DELETE'], allowedHeaders: ['Authorization', 'Content-Type'] }));
extension.use(rateLimit({ windowMs: 60_000, limit: 90, message: { error: 'Please wait a minute and try again.' } }));
extension.post('/pair', express.json({ limit: '1kb' }), handle(async (req, res) => {
    const { code } = z.object({ code: z.string().regex(/^\d{13}\.[a-f0-9]{64}$/) }).strict().parse(req.body);
    const token = secret();
    const valid = Number(code.split('.')[0]) > Date.now() && await prisma.user.updateMany({
        where: { extensionTokenHash: pending(code) }, data: { extensionTokenHash: paired(token) },
    });
    if (!valid || !valid.count)
        throw new HttpError(401, 'This code expired or was already used. Create another in Refill.');
    res.json({ token });
}));
extension.use(handle(async (req, res, next) => {
    const token = /^Bearer ([a-f0-9]{64})$/.exec(req.get('Authorization') ?? '')?.[1];
    const user = token && await prisma.user.findUnique({
        where: { extensionTokenHash: paired(token) }, select: { id: true },
    });
    if (!user)
        throw new HttpError(401, 'Connection revoked. Reconnect from Refill → Extension.');
    res.locals.user = user;
    res.locals.device = paired(token);
    next();
}));
extension.get('/profile', handle(async (_req, res) => {
    const profile = await prisma.candidateProfile.findUnique({
        where: { userId: res.locals.user.id },
        select: {
            fullName: true, email: true, phone: true, location: true,
            linkedinUrl: true, githubUrl: true, portfolioUrl: true,
        },
    });
    if (!profile)
        throw new HttpError(404, 'Save your profile in Refill first.');
    res.json(profile);
}));
extension.post('/answer-question', rateLimit({
    windowMs: 60_000, limit: 10, keyGenerator: (_req, res) => res.locals.user.id,
    message: { error: 'Please wait a minute before drafting another answer.' },
}), express.json({ limit: '24kb' }), handle(async (req, res) => {
    const answer = await answerApplicationQuestion(res.locals.user.id, req.body);
    res.json({
        answer: answer.answer, confidence: answer.confidence, missingFacts: answer.missingFacts,
        modelUsed: answer.modelUsed, fallbackUsed: answer.fallbackUsed,
    });
}));
extension.delete('/connection', handle(async (_req, res) => {
    await prisma.user.updateMany({
        where: { id: res.locals.user.id, extensionTokenHash: res.locals.device },
        data: { extensionTokenHash: null },
    });
    res.sendStatus(204);
}));
