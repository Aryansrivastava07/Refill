import { env } from '../config/env.js';
import { prisma } from './prisma.js';
import { HttpError } from '../middleware/errorHandler.js';
import { eligibleQueueItems, queueOrder } from './morningQueue.js';

export class TelegramRejected extends HttpError {
  constructor(readonly providerStatus: number, detail = '') {
    super(502, detail ? `Telegram rejected the request: ${detail}` : 'Telegram rejected the request.');
  }
}

type BotMethod = 'sendMessage' | 'getFile' | 'getMe' | 'getUpdates' | 'deleteWebhook' | 'setWebhook';

let discoveredBotUsername = '';

export function getBotUsername() {
  return env.TELEGRAM_BOT_USERNAME || discoveredBotUsername;
}

export function isTelegramPollingEnabled() {
  if (!env.TELEGRAM_BOT_TOKEN.trim()) return false;
  if (env.TELEGRAM_WEBHOOK_URL.trim() && env.TELEGRAM_WEBHOOK_SECRET.trim()) return false;
  return env.TELEGRAM_POLLING || env.NODE_ENV !== 'production';
}

export async function botCall(method: BotMethod, payload: object = {}) {
  const timeoutMs = method === 'getUpdates' ? 35000 : 10000;
  const res = await fetch('https://api.telegram.org/bot' + env.TELEGRAM_BOT_TOKEN.trim() + '/' + method, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const result = await res.json().catch(() => ({}));
  if (!res.ok || result.ok !== true) {
    throw new TelegramRejected(responseCode(res.status, result.error_code), typeof result.description === 'string' ? result.description : '');
  }
  return result.result;
}

function responseCode(status: number, apiCode: unknown) {
  return typeof apiCode === 'number' ? apiCode : status;
}

export const reply = (chat: string, text: string) =>
  botCall('sendMessage', { chat_id: chat, text, link_preview_options: { is_disabled: true } });

export async function claimTelegramTransport(onUpdate: (rawUpdate: unknown) => Promise<number>) {
  const token = env.TELEGRAM_BOT_TOKEN.trim();
  if (!token) return;

  try {
    const me = await botCall('getMe') as { username?: string };
    if (me?.username) discoveredBotUsername = me.username;
  } catch (err) {
    console.warn('[telegram:init]', err instanceof Error ? err.message : 'Unable to reach Telegram API');
  }

  const webhookOrigin = env.TELEGRAM_WEBHOOK_URL.trim().replace(/\/+$/, '');
  const webhookSecret = env.TELEGRAM_WEBHOOK_SECRET.trim();

  if (webhookOrigin && webhookSecret) {
    try {
      await botCall('setWebhook', {
        url: webhookOrigin + '/api/telegram/webhook',
        secret_token: webhookSecret,
        allowed_updates: ['message'],
      });
      console.log('[telegram:webhook] Registered webhook for Refill (previous webhook replaced).');
    } catch (err) {
      console.error('[telegram:webhook]', err instanceof Error ? err.message : 'Failed to register webhook');
    }
    return;
  }

  if (!isTelegramPollingEnabled()) return;

  try {
    // Retiring any webhook left over from another project (e.g. Insta Clip) so forwarded messages route here.
    await botCall('deleteWebhook', { drop_pending_updates: false });
    console.log('[telegram:polling] Cleared previous webhook and started local polling for @' + (getBotUsername() || 'bot'));
  } catch (err) {
    console.error('[telegram:polling]', err instanceof Error ? err.message : 'Failed to clear previous webhook');
  }

  let offset = 0;
  let running = true;
  const poll = async () => {
    while (running) {
      try {
        const updates = await botCall('getUpdates', {
          offset,
          timeout: 25,
          allowed_updates: ['message'],
        }) as Array<{ update_id?: number }>;
        for (const u of updates) {
          if (typeof u.update_id === 'number') offset = Math.max(offset, u.update_id + 1);
          try {
            await onUpdate(u);
          } catch (err) {
            console.error('[telegram:update]', err instanceof Error ? err.message : 'Failed to process update');
          }
        }
      } catch (err) {
        if (err instanceof TelegramRejected && err.providerStatus === 409) {
          console.error('[telegram:polling] Conflict (409): another server (such as the old Insta Clip project) is still polling this bot token. Stop that server or rotate the bot token in @BotFather.');
          await new Promise(resolve => setTimeout(resolve, 10000));
        } else {
          console.warn('[telegram:polling]', err instanceof Error ? err.message : 'Polling error; retrying');
          await new Promise(resolve => setTimeout(resolve, 3000));
        }
      }
    }
  };
  void poll();
  return () => { running = false; };
}

export async function digests(now = new Date()) {
  const ist = new Date(now.getTime() + 19800000).toISOString();
  const day = ist.slice(0, 10);
  const due = {
    digestEnabled: true,
    telegramChatId: { not: null },
    digestTimeIst: { lte: ist.slice(11, 16) },
    OR: [{ lastDigestDay: null }, { lastDigestDay: { lt: day } }],
  };
  const users = await prisma.user.findMany({ where: due, select: { id: true, telegramChatId: true } });
  let sent = 0, failures = 0;
  for (const user of users) {
    const top = await prisma.queueItem.findMany({
      where: eligibleQueueItems(user.id, now),
      orderBy: queueOrder,
      take: 3,
      select: { matchScore: true, jobLead: { select: { role: true, company: true } } },
    });
    if (!top.length) continue;
    const claim = await prisma.user.updateMany({ where: { ...due, id: user.id, telegramChatId: user.telegramChatId }, data: { lastDigestDay: day } });
    if (!claim.count) continue;
    try {
      await reply(user.telegramChatId!, [
        'Your Refill morning queue',
        ...top.map(i => i.jobLead.role + ' at ' + i.jobLead.company + ' · ' + i.matchScore + '%'),
        env.CORS_ORIGIN.split(',')[0].trim() + '/#account/queue',
      ].join('\n'));
      sent++;
    } catch (error) {
      failures++;
      // A timed-out send may already have reached the chat. Keep its daily claim.
      if (error instanceof TelegramRejected && error.providerStatus >= 400 && error.providerStatus < 500) {
        await prisma.user.updateMany({
          where: { id: user.id, telegramChatId: user.telegramChatId, lastDigestDay: day },
          data: error.providerStatus === 403 ? { telegramChatId: null, telegramUsername: null } : { lastDigestDay: null },
        });
      }
    }
  }
  return { processed: users.length, created: sent, failures };
}
