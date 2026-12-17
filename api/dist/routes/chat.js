import express, { Router } from 'express';
import { randomBytes, createHash, createHmac, timingSafeEqual } from 'node:crypto';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { candidateForRank, syncUserQueue, wakeSnoozed } from '../lib/queue.js';
import { currentRecommendations, eligibleQueueItems, queueOrder } from '../lib/morningQueue.js';
import { candidateSchema } from '../lib/gemini.js';
import { env } from '../config/env.js';
import { HttpError, handle } from '../middleware/errorHandler.js';
export const chat = Router();
export const whatsapp = Router();
const url = () => env.CORS_ORIGIN.split(',')[0].trim().replace(/\/$/, '');
const hash = (s) => createHash('sha256').update(s).digest('hex');
const enabled = () => Boolean(process.env.WHATSAPP_ACCESS_TOKEN &&
    process.env.WHATSAPP_APP_SECRET &&
    process.env.WHATSAPP_VERIFY_TOKEN &&
    process.env.WHATSAPP_PHONE_ID &&
    process.env.WHATSAPP_NUMBER &&
    process.env.WHATSAPP_GRAPH_VERSION);
const safeFields = { prompt: true, reply: true, createdAt: true };
const limit = rateLimit({ windowMs: 60000, limit: 12, keyGenerator: (_req, res) => res.locals.user.id });
async function reply(userId, prompt, externalId) {
    let answer;
    const preference = /^(?:set |my )?(roles|cities|work mode)(?: to| are| is|:)?\s+(.+)$/i.exec(prompt);
    if (preference) {
        const profile = await prisma.candidateProfile.findUnique({ where: { userId } });
        const parsed = candidateSchema.safeParse(profile?.parsedJson);
        if (!profile || !parsed.success)
            answer = 'Add your resume first: ' + url() + '/#account/profile';
        else {
            const values = [
                ...new Set(preference[2]
                    .split(',')
                    .map((v) => v.trim())
                    .filter(Boolean)),
            ].slice(0, 12);
            const key = preference[1].toLowerCase();
            const workModes = values
                .map((v) => v.toUpperCase().replace(/[- ]/g, ''))
                .filter((v) => ['REMOTE', 'ONSITE', 'HYBRID'].includes(v));
            if (!values.length || (key === 'work mode' && workModes.length !== values.length))
                answer = 'Choose remote, hybrid or onsite.';
            else {
                const data = key === 'roles'
                    ? { targetRoles: values, parsedJson: { ...parsed.data, targetRoles: values } }
                    : key === 'cities'
                        ? { onsiteCities: values }
                        : { workModes, parsedJson: { ...parsed.data, workModes } };
                const changed = await prisma.candidateProfile.updateMany({
                    where: { userId, updatedAt: profile.updatedAt },
                    data,
                });
                if (changed.count) {
                    await syncUserQueue(userId, { skipAi: true });
                    answer =
                        'Updated ' +
                            key +
                            ' to ' +
                            values.join(', ') +
                            '. Your refreshed matches: ' +
                            url() +
                            '/#account/queue';
                }
                else
                    answer = 'Your profile changed. Send your preference again.';
            }
        }
    }
    else if (/referral/i.test(prompt))
        answer =
            'Open a job’s Details to find employees and review referral notes. Your requests: ' +
                url() +
                '/#account/referrals';
    else if (/applied|history|interview|offer/i.test(prompt)) {
        const rows = await prisma.queueItem.findMany({
            where: { userId, status: 'APPLIED', historyHidden: false },
            orderBy: { appliedAt: 'desc' },
            take: 5,
            include: { jobLead: { select: { company: true, role: true } } },
        });
        answer =
            (rows
                .map((r) => r.jobLead.role + ' · ' + r.jobLead.company + ' · ' + (r.outcome || 'Awaiting reply'))
                .join('\n') || 'Your application history is empty.') +
                '\n' +
                url() +
                '/#account/applied';
    }
    else if (/apply|picked|send/i.test(prompt)) {
        answer =
            'Review your picked jobs, choose your resume and authorize submission here: ' +
                url() +
                '/#account/picked';
    }
    else if (/job|queue|match|hello|hi\b/i.test(prompt)) {
        await wakeSnoozed(userId);
        const now = new Date();
        const [profile, queued] = await Promise.all([
            prisma.candidateProfile.findUnique({ where: { userId } }),
            prisma.queueItem.findMany({
                where: eligibleQueueItems(userId, now), orderBy: queueOrder,
                select: { matchScore: true, matchReason: true, jobLead: true },
            }),
        ]);
        const rows = currentRecommendations(queued, candidateForRank(profile), now).slice(0, 5);
        answer =
            (rows.map((r) => r.jobLead.role + ' · ' + r.jobLead.company + ' · ' + r.jobLead.location).join('\n') ||
                'Upload your resume and refresh matches to build your queue.') +
                '\n' +
                url() +
                '/#account/queue';
    }
    else
        answer = 'Ask about jobs, picked roles, referrals or application history.';
    return prisma.workspaceMessage.create({
        data: { userId, prompt, reply: answer, externalId },
        select: safeFields,
    });
}
chat.get('/', handle(async (_req, res) => {
    const userId = res.locals.user.id;
    const rows = await prisma.workspaceMessage.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        take: 50,
        select: safeFields,
    });
    const user = await prisma.user.findUniqueOrThrow({
        where: { id: userId },
        select: { whatsappNumber: true },
    });
    res.json({ messages: rows.reverse(), linked: Boolean(user.whatsappNumber), enabled: enabled() });
}));
chat.post('/', limit, express.json({ limit: '2kb' }), handle(async (req, res) => {
    const { prompt } = z.object({ prompt: z.string().trim().min(1).max(500) }).parse(req.body);
    res.json(await reply(res.locals.user.id, prompt));
}));
chat.post('/link', limit, handle(async (_req, res) => {
    if (!enabled())
        throw new HttpError(503, 'Configure the WhatsApp Cloud API first.');
    const code = randomBytes(16).toString('hex');
    await prisma.user.update({
        where: { id: res.locals.user.id },
        data: { whatsappCode: hash(code), whatsappCodeExpires: new Date(Date.now() + 600000) },
    });
    res.json({
        url: 'https://wa.me/' + process.env.WHATSAPP_NUMBER + '?text=' + encodeURIComponent('Link ' + code),
    });
}));
chat.delete('/link', handle(async (_req, res) => {
    await prisma.user.update({
        where: { id: res.locals.user.id },
        data: { whatsappNumber: null, whatsappCode: null, whatsappCodeExpires: null },
    });
    res.sendStatus(204);
}));
whatsapp.get('/', (req, res) => {
    if (enabled() &&
        req.query['hub.mode'] === 'subscribe' &&
        req.query['hub.verify_token'] === process.env.WHATSAPP_VERIFY_TOKEN)
        res.type('text').send(String(req.query['hub.challenge']));
    else
        res.sendStatus(403);
});
whatsapp.post('/', express.raw({ type: 'application/json', limit: '256kb' }), handle(async (req, res) => {
    if (!enabled() || !Buffer.isBuffer(req.body))
        throw new HttpError(503, 'WhatsApp is unavailable.');
    const expected = Buffer.from('sha256=' + createHmac('sha256', process.env.WHATSAPP_APP_SECRET).update(req.body).digest('hex'));
    const actual = Buffer.from(req.get('x-hub-signature-256') || '');
    if (actual.length !== expected.length || !timingSafeEqual(expected, actual))
        throw new HttpError(403, 'Invalid signature.');
    const payload = JSON.parse(req.body.toString('utf8'));
    for (const entry of payload.entry || [])
        for (const change of entry.changes || []) {
            if (change.value?.metadata?.phone_number_id !== process.env.WHATSAPP_PHONE_ID)
                continue;
            for (const m of change.value.messages || []) {
                if (m.type !== 'text' || !/^\d{6,16}$/.test(m.from) || !m.id)
                    continue;
                const text = String(m.text.body).trim().slice(0, 500);
                const link = /^link ([a-f\d]{32})$/i.exec(text);
                if (link) {
                    await prisma.user.updateMany({
                        where: { whatsappCode: hash(link[1]), whatsappCodeExpires: { gt: new Date() } },
                        data: { whatsappNumber: m.from, whatsappCode: null, whatsappCodeExpires: null },
                    });
                }
                const user = await prisma.user.findUnique({
                    where: { whatsappNumber: m.from },
                    select: { id: true },
                });
                if (!user)
                    continue;
                if (await prisma.workspaceMessage.findUnique({ where: { externalId: m.id } }))
                    continue;
                const row = await reply(user.id, link ? 'Jobs' : text, m.id);
                const response = await fetch('https://graph.facebook.com/' +
                    process.env.WHATSAPP_GRAPH_VERSION +
                    '/' +
                    process.env.WHATSAPP_PHONE_ID +
                    '/messages', {
                    method: 'POST',
                    headers: {
                        Authorization: 'Bearer ' + process.env.WHATSAPP_ACCESS_TOKEN,
                        'Content-Type': 'application/json',
                    },
                    signal: AbortSignal.timeout(12000),
                    body: JSON.stringify({
                        messaging_product: 'whatsapp',
                        to: m.from,
                        type: 'text',
                        text: { body: row.reply },
                    }),
                });
                if (!response.ok) {
                    await prisma.workspaceMessage.deleteMany({ where: { externalId: m.id } });
                    throw new HttpError(502, 'WhatsApp delivery failed.');
                }
            }
        }
    res.sendStatus(200);
}));
