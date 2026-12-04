import { env } from '../config/env.js';
import { prisma } from './prisma.js';
import { HttpError } from '../middleware/errorHandler.js';
class TelegramRejected extends HttpError {
  constructor(readonly providerStatus: number) { super(502, 'Telegram rejected the request.'); }
}
export async function botCall(method: 'sendMessage' | 'getFile', payload: object) {
  const res = await fetch('https://api.telegram.org/bot' + env.TELEGRAM_BOT_TOKEN + '/' + method, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(10000) });
  const result = await res.json();
  if (!res.ok || result.ok !== true) throw new TelegramRejected(responseCode(res.status, result.error_code));
  return result.result;
}
function responseCode(status: number, apiCode: unknown) { return typeof apiCode === 'number' ? apiCode : status; }
export const reply = (chat: string, text: string) => botCall('sendMessage', { chat_id: chat, text, link_preview_options: { is_disabled: true } });
export async function digests(now = new Date()) {
  const ist = new Date(now.getTime() + 19800000).toISOString();
  const day = ist.slice(0,10);
  const due = { digestEnabled: true, telegramChatId: { not: null }, digestTimeIst: { lte: ist.slice(11,16) }, OR: [{ lastDigestDay: null }, { lastDigestDay: { lt: day } }] };
  const users = await prisma.user.findMany({ where: due, select: { id: true, telegramChatId: true } });
  let sent = 0, failures = 0;
  for (const user of users) {
    const top = await prisma.queueItem.findMany({ where: { userId: user.id, status: 'QUEUED', jobLead: { linkStatus: { not: 'EXPIRED' } } }, orderBy: { matchScore: 'desc' }, take: 3, include: { jobLead: true } });
    if (!top.length) continue;
    const claim = await prisma.user.updateMany({ where: { ...due, id: user.id, telegramChatId: user.telegramChatId }, data: { lastDigestDay: day } });
    if (!claim.count) continue;
    try {
      await reply(user.telegramChatId!, ['Your referFill morning queue', ...top.map(i => i.jobLead.role + ' at ' + i.jobLead.company + ' · ' + i.matchScore + '%'), env.CORS_ORIGIN.split(',')[0].trim() + '/#account/queue'].join('\n'));
      sent++;
    } catch (error) {
      failures++;
      // A timed-out send may already have reached the chat. Keep its daily claim.
      if (error instanceof TelegramRejected && error.providerStatus >= 400 && error.providerStatus < 500) {
        await prisma.user.updateMany({ where: { id: user.id, telegramChatId: user.telegramChatId, lastDigestDay: day },
          data: error.providerStatus === 403 ? { telegramChatId: null, telegramUsername: null } : { lastDigestDay: null } });
      }
    }
  }
  return { processed: users.length, created: sent, failures };
}
