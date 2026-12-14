import express, { Router } from 'express';
import { createHash, createHmac, randomBytes, randomInt } from 'node:crypto';
import { Prisma } from '@prisma/client';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { env } from '../config/env.js';
import { answerApplicationQuestion } from '../lib/applyAssistant.js';
import { prisma } from '../lib/prisma.js';
import { botCall, effectiveWebhookOrigin, effectiveWebhookSecret, getBotUsername, isTelegramPollingEnabled } from '../lib/telegram.js';
import { HttpError, handle } from '../middleware/errorHandler.js';
export const tokenHash = (token) => createHash('sha256').update(token).digest('hex');
export const codeHash = (code) => createHmac('sha256', Buffer.from(env.ENCRYPTION_KEY, 'hex')).update('telegram:' + code).digest('hex');
export const integrations = Router();
function telegramMode() {
    if (!env.TELEGRAM_BOT_TOKEN.trim())
        return 'unconfigured';
    if (effectiveWebhookOrigin() && effectiveWebhookSecret())
        return 'webhook';
    if (isTelegramPollingEnabled())
        return 'polling';
    return 'unconfigured';
}
integrations.get('/', handle(async (_req, res) => {
    const u = await prisma.user.findUniqueOrThrow({
        where: { id: res.locals.user.id },
        select: { digestEnabled: true, digestTimeIst: true, telegramChatId: true, extensionTokenHash: true },
    });
    res.json({
        digestEnabled: u.digestEnabled,
        digestTimeIst: u.digestTimeIst,
        telegramLinked: !!u.telegramChatId,
        extensionPaired: !!u.extensionTokenHash,
        botUsername: getBotUsername(),
        telegramConfigured: telegramMode() !== 'unconfigured',
        telegramMode: telegramMode(),
    });
}));
integrations.put('/digest', express.json({ limit: '2kb' }), handle(async (req, res) => {
    const data = z.object({ digestEnabled: z.boolean(), digestTimeIst: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/) }).strict().parse(req.body);
    await prisma.user.update({ where: { id: res.locals.user.id }, data });
    res.sendStatus(204);
}));
integrations.post('/telegram', handle(async (_req, res) => {
    if (telegramMode() === 'unconfigured') {
        throw new HttpError(503, 'Add TELEGRAM_BOT_TOKEN in .env and restart the API first.');
    }
    const expiresAt = new Date(Date.now() + 600000);
    for (let attempt = 0; attempt < 6; attempt++) {
        const code = randomInt(1000000).toString().padStart(6, '0');
        try {
            await prisma.user.update({ where: { id: res.locals.user.id }, data: { telegramLinkCode: codeHash(code), telegramLinkExpiresAt: expiresAt } });
            res.json({ code, expiresAt });
            return;
        }
        catch (e) {
            if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002'))
                throw e;
        }
    }
    throw new HttpError(503, 'Try generating a code again.');
}));
integrations.post('/telegram/claim', handle(async (_req, res) => {
    if (!env.TELEGRAM_BOT_TOKEN.trim()) {
        throw new HttpError(409, 'Add TELEGRAM_BOT_TOKEN in .env first.');
    }
    const webhookOrigin = effectiveWebhookOrigin();
    const webhookSecret = effectiveWebhookSecret();
    if (webhookOrigin && webhookSecret) {
        await botCall('setWebhook', {
            url: webhookOrigin + '/api/telegram/webhook',
            secret_token: webhookSecret,
            allowed_updates: ['message'],
        });
    }
    else {
        await botCall('deleteWebhook', { drop_pending_updates: false });
    }
    res.json({ mode: telegramMode(), botUsername: getBotUsername() });
}));
integrations.delete('/telegram', handle(async (_req, res) => {
    await prisma.user.update({ where: { id: res.locals.user.id }, data: { telegramChatId: null, telegramUsername: null, telegramLinkCode: null, telegramLinkExpiresAt: null } });
    res.sendStatus(204);
}));
integrations.post('/extension', handle(async (_req, res) => {
    const token = randomBytes(32).toString('hex');
    await prisma.user.update({ where: { id: res.locals.user.id }, data: { extensionTokenHash: tokenHash(token) } });
    res.json({ token });
}));
integrations.delete('/extension', handle(async (_req, res) => {
    await prisma.user.update({ where: { id: res.locals.user.id }, data: { extensionTokenHash: null } });
    res.sendStatus(204);
}));
export const extensionProfile = handle(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const token = /^Bearer ([a-f0-9]{64})$/.exec(req.header('authorization') || '')?.[1];
    const user = token && await prisma.user.findUnique({
        where: { extensionTokenHash: tokenHash(token) },
        select: {
            profile: {
                select: { fullName: true, email: true, phone: true, location: true, linkedinUrl: true, githubUrl: true, portfolioUrl: true },
            },
        },
    });
    if (!user)
        throw new HttpError(401, 'Pair the extension again in Integrations.');
    if (!user.profile)
        throw new HttpError(404, 'Parse your resume in Refill first.');
    res.json(user.profile);
});
export const extensionAiLimit = rateLimit({
    windowMs: 60_000,
    limit: 25,
    validate: { xForwardedForHeader: false },
    message: { error: 'Too many form assistant requests. Wait a moment before asking again.' },
});
export const extensionAnswerQuestion = handle(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const token = /^Bearer ([a-f0-9]{64})$/.exec(req.header('authorization') || '')?.[1];
    const user = token && await prisma.user.findUnique({
        where: { extensionTokenHash: tokenHash(token) },
        select: { id: true },
    });
    if (!user)
        throw new HttpError(401, 'Pair the extension again in Integrations.');
    res.json(await answerApplicationQuestion(user.id, req.body));
});
