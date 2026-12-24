import express, { Router } from 'express';
import { timingSafeEqual, createHash } from 'node:crypto';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { env } from '../config/env.js';
import { prisma } from '../lib/prisma.js';
import { answerApplicationQuestion } from '../lib/applyAssistant.js';
import { captureLead, captureSchema, enqueueReelExtractionTask, shouldQueueAsyncExtraction } from '../lib/capture.js';
import { reply, botCall, effectiveWebhookSecret } from '../lib/telegram.js';
import { codeHash } from './integrations.js';
import { HttpError } from '../middleware/errorHandler.js';
const message = z.object({
    message_id: z.number().int().optional(),
    chat: z.object({ id: z.number().int(), type: z.string(), username: z.string().optional() }),
    text: z.string().optional(),
    caption: z.string().optional(),
    video: z.object({ file_id: z.string(), file_unique_id: z.string().optional(), file_size: z.number().optional() }).optional(),
    photo: z.array(z.object({ file_id: z.string(), file_unique_id: z.string().optional(), file_size: z.number().optional() })).optional(),
});
const update = z.object({ update_id: z.number().int().nonnegative(), message: message.optional() });
export const telegram = Router();
const digest = (s) => createHash('sha256').update(s).digest();
export async function handleTelegramUpdate(rawBody) {
    const event = update.parse(rawBody);
    if (event.message?.chat.type !== 'private')
        return 200;
    const id = event.update_id;
    const added = await prisma.telegramUpdate.createMany({ data: [{ id }], skipDuplicates: true });
    let previousReply = null;
    if (!added.count) {
        const reclaimed = await prisma.telegramUpdate.updateMany({
            where: { id, completed: false, claimedAt: { lt: new Date(Date.now() - 300000) } },
            data: { claimedAt: new Date() },
        });
        if (!reclaimed.count) {
            const record = await prisma.telegramUpdate.findUnique({ where: { id } });
            return record?.completed ? 200 : 503;
        }
        previousReply = (await prisma.telegramUpdate.findUniqueOrThrow({ where: { id } })).replyText;
    }
    const chat = String(event.message.chat.id);
    try {
        let response;
        try {
            response = previousReply ?? await processMessage(event.message, chat);
        }
        catch (e) {
            if (e instanceof HttpError && e.status < 500 && e.status !== 429) {
                response = e.message;
            }
            else {
                console.error('[telegram:process]', e instanceof Error ? e.message : e);
                response = 'Could not process that message right now — please try again shortly or paste the post caption.';
            }
        }
        if (!previousReply)
            await prisma.telegramUpdate.update({ where: { id }, data: { replyText: response } });
        await reply(chat, response);
        await prisma.telegramUpdate.update({ where: { id }, data: { completed: true } });
        return 200;
    }
    catch (e) {
        await prisma.telegramUpdate.updateMany({ where: { id, completed: false }, data: { claimedAt: new Date(0) } });
        throw e;
    }
}
telegram.post('/webhook', (req, res, next) => {
    const secret = effectiveWebhookSecret();
    if (!env.TELEGRAM_BOT_TOKEN || !secret || !timingSafeEqual(digest(req.header('X-Telegram-Bot-Api-Secret-Token') || ''), digest(secret))) {
        res.sendStatus(403);
        return;
    }
    next();
}, express.json({ limit: '64kb' }), rateLimit({
    windowMs: 60000,
    limit: 10,
    validate: { xForwardedForHeader: false },
    keyGenerator: req => String(req.body?.message?.chat?.id || 'other'),
}), (req, res) => {
    const parsed = update.safeParse(req.body);
    if (!parsed.success) {
        res.sendStatus(400);
        return;
    }
    // Acknowledge Telegram immediately so slow URL/video extraction does not trigger webhook retries.
    res.sendStatus(200);
    void handleTelegramUpdate(parsed.data).catch(err => {
        console.error('[telegram:webhook:async]', err instanceof Error ? err.message : err);
    });
});
async function processMessage(msg, chat) {
    const text = (msg.text || msg.caption || '').trim();
    const code = /^(?:\/(?:link|start)\s+)?(\d{6})$/.exec(text)?.[1];
    const user = await prisma.user.findUnique({ where: { telegramChatId: chat }, select: { id: true } });
    if (code) {
        if (user)
            return 'This chat is already linked. Disconnect it in Integrations before pairing again.';
        const result = await prisma.user.updateMany({
            where: { telegramLinkCode: codeHash(code), telegramLinkExpiresAt: { gt: new Date() }, telegramChatId: null },
            data: { telegramChatId: chat, telegramUsername: msg.chat.username || null, telegramLinkCode: null, telegramLinkExpiresAt: null },
        });
        return result.count ? 'Linked to Refill. Forward a hiring post, Reel URL or short MP4 to save a lead.' : 'Code invalid or expired. Generate another in Integrations.';
    }
    if (!user || text === '/start')
        return user ? 'Forward a hiring post to capture a lead in Refill, or send /ask <job form question> to draft an answer from your resume.' : 'Open Refill Integrations and send the six-digit linking code here.';
    if (/^\/ask(?:\s+|$)/i.test(text)) {
        const question = text.replace(/^\/ask\s*/i, '').trim();
        if (question.length < 2)
            return 'Send a question after /ask, for example: /ask Why do you want to join this company?';
        const draft = await answerApplicationQuestion(user.id, { question });
        const missing = draft.missingFacts.length ? `\n\nConfirm before submitting: ${draft.missingFacts.join(', ')}` : '';
        const modelNote = draft.fallbackUsed ? `Fallback (${draft.modelUsed})` : draft.modelUsed;
        return `${draft.answer}${missing}\n\n— Drafted by ${modelNote}`;
    }
    const url = text.match(/https?:\/\/[^\s<>]+/i)?.[0];
    let file;
    if (msg.video) {
        const max = 4 * 1024 * 1024;
        if ((msg.video.file_size ?? Infinity) > max)
            return 'For clips over 4 MB, forward the Reel URL or paste its caption.';
        const meta = await botCall('getFile', { file_id: msg.video.file_id });
        if (!/^videos\/[\w.-]+$/.test(meta.file_path) || meta.file_size > max)
            return 'Please paste the caption for this video.';
        const response = await fetch('https://api.telegram.org/file/bot' + env.TELEGRAM_BOT_TOKEN.trim() + '/' + meta.file_path, { redirect: 'error', signal: AbortSignal.timeout(15000) });
        if (!response.ok)
            throw new HttpError(502, 'Video download failed.');
        const bytes = Buffer.from(await response.arrayBuffer());
        if (bytes.length > max)
            return 'Please paste the caption for this video.';
        file = { name: 'reel.mp4', base64: bytes.toString('base64') };
    }
    else if (msg.photo?.length) {
        const max = 4 * 1024 * 1024;
        const largest = msg.photo[msg.photo.length - 1];
        if ((largest.file_size ?? 0) > max)
            return 'For images over 4 MB, forward the URL or paste the caption.';
        const meta = await botCall('getFile', { file_id: largest.file_id });
        if (!/^photos\/[\w.-]+$/.test(meta.file_path) || meta.file_size > max)
            return 'Please paste the caption for this image.';
        const response = await fetch('https://api.telegram.org/file/bot' + env.TELEGRAM_BOT_TOKEN.trim() + '/' + meta.file_path, { redirect: 'error', signal: AbortSignal.timeout(15000) });
        if (!response.ok)
            throw new HttpError(502, 'Image download failed.');
        const bytes = Buffer.from(await response.arrayBuffer());
        if (bytes.length > max)
            return 'Please paste the caption for this image.';
        const ext = meta.file_path.split('.').pop()?.toLowerCase();
        const safeExt = ['jpg', 'jpeg', 'png', 'webp'].includes(ext || '') ? ext : 'jpg';
        file = { name: 'post.' + safeExt, base64: bytes.toString('base64') };
    }
    const input = captureSchema.safeParse({ url, text: text && text !== url ? text : undefined, file });
    if (!input.success)
        return 'Forward a hiring post, public URL, image, or MP4 clip.';
    const sourceAnchor = !url
        ? (msg.video?.file_unique_id
            ? `urn:tg-video:${msg.video.file_unique_id}`
            : msg.photo?.length && msg.photo[msg.photo.length - 1].file_unique_id
                ? `urn:tg-photo:${msg.photo[msg.photo.length - 1].file_unique_id}`
                : msg.message_id
                    ? `urn:tg-msg:${chat}:${msg.message_id}`
                    : undefined)
        : undefined;
    if (shouldQueueAsyncExtraction(input.data)) {
        const task = await enqueueReelExtractionTask(user.id, {
            url: input.data.url,
            text: input.data.text,
            telegramChatId: chat,
        });
        return `Checking the reel and searching for the job listing (task ${task.id}). See Social leads or Missed for closed jobs.`;
    }
    const result = await captureLead(user.id, input.data, { telegram: true, sourceAnchor });
    return result.aiUsed
        ? 'Saved to your Refill workspace.'
        : `Saved to your Refill workspace (${result.warning || 'basic capture — open Social leads to review or re-extract with AI'}).`;
}
