import express, { Router } from 'express';
import { createHmac, randomInt } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { env } from '../config/env.js';
import { prisma } from '../lib/prisma.js';
import { botCall, effectiveWebhookOrigin, effectiveWebhookSecret, getBotUsername, isTelegramPollingEnabled } from '../lib/telegram.js';
import { HttpError, handle } from '../middleware/errorHandler.js';
import { encryptSecret } from '../lib/crypto.js';
import { alertsEnabled, withAlerts } from '../lib/matchAlerts.js';
import { deviceHash, subscriptionSchema, vapidConfig } from '../lib/push.js';

export const codeHash = (code: string) => createHmac('sha256', Buffer.from(env.ENCRYPTION_KEY, 'hex')).update('telegram:' + code).digest('hex');

export const integrations = Router();

integrations.get('/push', handle(async (_req, res) => {
  const vapid = vapidConfig();
  const device = vapid && await prisma.pushDevice.findFirst({
    where: { sessionHash: res.locals.sessionHash }, select: { endpointHash: true, subscriptionEnc: true },
  });
  res.json({ publicKey: vapid?.publicKey ?? null, enabled: Boolean(device), instant: device ? alertsEnabled(device.subscriptionEnc) : false });
}));

integrations.patch('/push', express.json({ limit: '1kb' }), handle(async (req, res) => {
  const { instant } = z.object({ instant: z.boolean() }).parse(req.body);
  const sessionHash = res.locals.sessionHash;
  const device = await prisma.pushDevice.findFirst({ where: { sessionHash } });
  if (!device) throw new HttpError(409, 'Enable notifications on this device first.');
  const result = await prisma.pushDevice.updateMany({
    where: { sessionHash, endpointHash: device.endpointHash, subscriptionEnc: device.subscriptionEnc },
    data: { subscriptionEnc: withAlerts(device.subscriptionEnc, instant ? Date.now() : null) },
  });
  if (!result.count) throw new HttpError(409, 'Device settings changed. Please retry.');
  res.sendStatus(204);
}));

integrations.put('/push', express.json({ limit: '8kb' }), handle(async (req, res) => {
  if (!vapidConfig()) throw new HttpError(503, 'Push notifications are not configured.');
  const subscription = subscriptionSchema.parse(req.body);
  const endpointHash = deviceHash(subscription.endpoint);
  const sessionHash = res.locals.sessionHash;
  const subscriptionEnc = encryptSecret(JSON.stringify(subscription)).encrypted;
  await prisma.$transaction([
    prisma.pushDevice.deleteMany({ where: { sessionHash, endpointHash: { not: endpointHash } } }),
    prisma.pushDevice.upsert({
      where: { endpointHash },
      create: { endpointHash, sessionHash, subscriptionEnc },
      update: { sessionHash, subscriptionEnc },
    }),
  ]);
  res.sendStatus(204);
}));

integrations.delete('/push', handle(async (_req, res) => {
  await prisma.pushDevice.deleteMany({ where: { sessionHash: res.locals.sessionHash } });
  res.sendStatus(204);
}));

function telegramMode() {
  if (!env.TELEGRAM_BOT_TOKEN.trim()) return 'unconfigured' as const;
  if (effectiveWebhookOrigin() && effectiveWebhookSecret()) return 'webhook' as const;
  if (isTelegramPollingEnabled()) return 'polling' as const;
  return 'unconfigured' as const;
}

integrations.get('/', handle(async (_req, res) => {
  const u = await prisma.user.findUniqueOrThrow({
    where: { id: res.locals.user.id },
    select: { digestEnabled: true, digestTimeIst: true, telegramChatId: true },
  });
  const mode = telegramMode();
  res.json({
    digestEnabled: u.digestEnabled,
    digestTimeIst: u.digestTimeIst,
    telegramLinked: !!u.telegramChatId,
    botUsername: getBotUsername(),
    telegramConfigured: mode !== 'unconfigured',
    telegramAvailable: mode !== 'unconfigured',
    telegramMode: mode,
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
    } catch (e) { if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')) throw e; }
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
  } else {
    await botCall('deleteWebhook', { drop_pending_updates: false });
  }
  res.json({ mode: telegramMode(), botUsername: getBotUsername() });
}));

integrations.delete('/telegram', handle(async (_req, res) => {
  await prisma.user.update({ where: { id: res.locals.user.id }, data: { telegramChatId: null, telegramUsername: null, telegramLinkCode: null, telegramLinkExpiresAt: null } });
  res.sendStatus(204);
}));
