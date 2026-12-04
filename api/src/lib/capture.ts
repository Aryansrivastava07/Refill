import { z } from 'zod';
import { basicDraft, rank } from './queue.js';
import { leadKey } from './leadKey.js';
import { prisma } from './prisma.js';
import { decryptSecret } from './crypto.js';
import { HttpError } from '../middleware/errorHandler.js';
import { extract, leadSchema, readPublicPost, webUrl } from './gemini.js';
import { fileSchema, reelPart, type Part } from './uploads.js';
export async function userKey(id: string) {
  const user = await prisma.user.findUnique({ where: { id }, select: { geminiApiKeyEnc: true } });
  if (!user?.geminiApiKeyEnc) throw new HttpError(409, 'Add your Gemini key in Integrations first.');
  return decryptSecret(user.geminiApiKeyEnc);
}
function sourceType(url?: string): import('@prisma/client').SourceType {
  const host = url && new URL(url).hostname;
  if (host && /(^|\.)instagram\.com$/i.test(host)) return 'INSTAGRAM_REEL';
  if (host && /(^|\.)linkedin\.com$/i.test(host)) return 'LINKEDIN_URL';
  if (host === 't.me') return 'TELEGRAM_POST';
  return 'MANUAL';
}
export const captureSchema = z.object({ url: webUrl.optional(), text: z.string().trim().min(1).max(100000).optional(), file: fileSchema.optional() }).strict()
  .refine(i => i.url || i.text || i.file, 'Add a URL, caption, or clip.');
export async function captureLead(userId: string, input: z.infer<typeof captureSchema>, telegram = false) {
  const key = await userKey(userId);
  const parts: Part[] = [];
  let sourceText = input.text;
  if (!sourceText && !input.file && input.url) sourceText = await readPublicPost(key, input.url);
  if (sourceText) parts.push({ text: sourceText });
  if (input.file) parts.push(reelPart(input.file));
  const parsed = await extract(key, 'Extract one hiring opportunity. For unrelated content or missing company or role, leave the missing required fields empty. Include an apply URL only when present.', parts, leadSchema);
  const dedupeKey = leadKey(parsed.company, parsed.role, parsed.applyUrl || input.url || '');
  const data = { ...parsed, ownerId: userId, scopeKey: userId, dedupeKey, sourceType: telegram && sourceType(input.url) === 'MANUAL' ? 'TELEGRAM_POST' as const : sourceType(input.url), sourceUrl: input.url ?? null, rawSourceText: sourceText ?? null, deadline: parsed.deadline ? new Date(parsed.deadline) : null, recruiterEmail: parsed.recruiterEmail || null, linkStatus: 'UNKNOWN' as const };
  const id = await prisma.$transaction(async tx => {
    // Earlier captures kept tracking parameters in their hash. Reuse those records and their queue history.
    const previous = await tx.jobLead.findMany({ where: { ownerId: userId, company: { equals: parsed.company, mode: 'insensitive' }, role: { equals: parsed.role, mode: 'insensitive' } }, select: { dedupeKey: true, company: true, role: true, applyUrl: true, sourceUrl: true } });
    const key = previous.find(j => leadKey(j.company, j.role, j.applyUrl || j.sourceUrl || '') === dedupeKey)?.dedupeKey || dedupeKey;
    const saved = { ...data, dedupeKey: key };
    const lead = await tx.jobLead.upsert({ where: { scopeKey_dedupeKey: { scopeKey: userId, dedupeKey: key } }, create: saved, update: saved });
    const user = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { name: true, profile: true } });
    const match = rank(lead, user.profile);
    await tx.queueItem.upsert({ where: { userId_jobLeadId: { userId, jobLeadId: lead.id } }, create: { userId, jobLeadId: lead.id, ...match, ...basicDraft(lead, user.profile?.fullName || user.name) }, update: match });
    return lead.id;
  });
  return id;
}
