import { createHash } from 'node:crypto';
import { env } from '../config/env.js';
import { z } from 'zod';
import { basicDraft, candidateForRank, rank } from './queue.js';
import { leadKey } from './leadKey.js';
import { prisma } from './prisma.js';
import { decryptSecret } from './crypto.js';
import { HttpError } from '../middleware/errorHandler.js';
import { extract, extractFromUrl, leadSchema, webUrl } from './gemini.js';
import { fallbackLeadFromSource, fetchPublicPostContent } from './publicPost.js';
import { fileSchema, mediaPart, type Part } from './uploads.js';

export const leadExtractTask = 'Extract one hiring opportunity. For unrelated content or missing company or role, leave the missing required fields empty. Summarize the responsibilities in one or two sentences. Copy stated experience requirements and compensation including currency, period and whether it is base pay or CTC. Leave missing fields empty. Include an apply URL only when present.';

export async function expandSourceContent(url?: string, initialText?: string, file?: z.infer<typeof fileSchema>) {
  let sourceText = initialText;
  let directFetched = false;
  let mediaParts: Part[] = [];
  const needsUrlExpansion = Boolean(url && !file && (!sourceText || sourceText.replace(url, '').trim().length < 80));
  if (needsUrlExpansion && url) {
    const content = await fetchPublicPostContent(url, { includeMedia: true });
    if (content.text && !sourceText?.includes(content.text)) {
      directFetched = true;
      sourceText = [sourceText, content.text].filter(Boolean).join('\n\n');
    } else if (content.text && sourceText) {
      directFetched = true;
    }
    mediaParts = content.mediaParts;
  }
  return { sourceText, directFetched, mediaParts, needsUrlExpansion };
}

export async function extractLeadFromContent(params: {
  key: string;
  url?: string;
  sourceText?: string;
  directFetched: boolean;
  mediaParts: Part[];
  needsUrlExpansion: boolean;
  file?: z.infer<typeof fileSchema>;
}) {
  const { key, url, sourceText, directFetched, mediaParts, needsUrlExpansion, file } = params;
  const parts: Part[] = [];
  if (sourceText) parts.push({ text: sourceText });
  if (file) parts.push(mediaPart(file));
  for (const m of mediaParts) parts.push(m);

  const captionOnly = url ? (sourceText || '').replace(url, '').trim() : (sourceText || '').trim();
  if (needsUrlExpansion && !directFetched && mediaParts.length === 0 && url && !file) {
    try {
      return await extractFromUrl(key, leadExtractTask, url, sourceText || undefined, leadSchema);
    } catch (err) {
      if (err instanceof HttpError && err.status === 422 && captionOnly.length >= 15) {
        return extract(key, leadExtractTask, [{ text: sourceText || captionOnly }], leadSchema);
      }
      throw err;
    }
  }
  return extract(key, leadExtractTask, parts, leadSchema);
}

export async function userKey(id: string) {
  const user = await prisma.user.findUnique({ where: { id }, select: { geminiApiKeyEnc: true } });
  if (user?.geminiApiKeyEnc) {
    try {
      return decryptSecret(user.geminiApiKeyEnc);
    } catch {
      if (env.GEMINI_API_KEY.trim()) return env.GEMINI_API_KEY.trim();
      throw new HttpError(422, 'Your saved Gemini key could not be unlocked. Remove and re-save it in Integrations.');
    }
  }
  if (env.GEMINI_API_KEY.trim()) return env.GEMINI_API_KEY.trim();
  throw new HttpError(409, 'Add your Gemini key in Integrations first.');
}

function sourceType(url?: string): import('@prisma/client').SourceType {
  const host = url && new URL(url).hostname;
  if (host && /(^|\.)instagram\.com$/i.test(host)) return 'INSTAGRAM_REEL';
  if (host && /(^|\.)linkedin\.com$/i.test(host)) return 'LINKEDIN_URL';
  if (host === 't.me') return 'TELEGRAM_POST';
  return 'MANUAL';
}

export const captureSchema = z.object({
  url: webUrl.optional(),
  text: z.string().trim().min(1).max(100000).optional(),
  file: fileSchema.optional(),
}).strict().refine(i => i.url || i.text || i.file, 'Add a URL, caption, or clip.');

export type CaptureResult = {
  id: string;
  aiUsed: boolean;
  warning?: string;
};

export async function captureLead(
  userId: string,
  input: z.infer<typeof captureSchema>,
  options: boolean | { telegram?: boolean; sourceAnchor?: string } = false,
): Promise<CaptureResult> {
  const telegram = typeof options === 'boolean' ? options : Boolean(options.telegram);
  const explicitAnchor = typeof options === 'object' ? options.sourceAnchor : undefined;

  let key = '';
  let warning: string | undefined;
  try {
    key = await userKey(userId);
  } catch (err) {
    warning = err instanceof HttpError ? err.message : 'Gemini key not connected; saved with basic extraction.';
  }

  const expanded = await expandSourceContent(input.url, input.text, input.file);
  const sourceText = expanded.sourceText;

  let parsed: z.infer<typeof leadSchema> | null = null;
  let aiUsed = false;
  if (key && (sourceText || input.file || expanded.mediaParts.length > 0 || input.url)) {
    try {
      parsed = await extractLeadFromContent({ key, url: input.url, ...expanded, file: input.file });
      aiUsed = Boolean(parsed.company || parsed.role || parsed.summary || parsed.skills.length);
    } catch (err) {
      warning = err instanceof HttpError ? err.message : 'AI extraction unavailable; saved with basic capture.';
    }
  }

  const fallback = fallbackLeadFromSource(sourceText, input.url, Boolean(input.file));
  const finalLead = {
    company: parsed?.company || fallback.company,
    role: parsed?.role || fallback.role,
    location: parsed?.location || fallback.location,
    workMode: parsed?.workMode && parsed.workMode !== 'UNKNOWN' ? parsed.workMode : fallback.workMode,
    experienceLevel: parsed?.experienceLevel && parsed.experienceLevel !== 'UNKNOWN' ? parsed.experienceLevel : fallback.experienceLevel,
    summary: parsed?.summary || fallback.summary,
    compensation: parsed?.compensation || fallback.compensation,
    experienceText: parsed?.experienceText || fallback.experienceText,
    eligibility: parsed?.eligibility || fallback.eligibility,
    deadline: parsed?.deadline || fallback.deadline,
    recruiterEmail: parsed?.recruiterEmail || fallback.recruiterEmail,
    applyUrl: parsed?.applyUrl || fallback.applyUrl,
    skills: parsed?.skills?.length ? parsed.skills : fallback.skills,
  };

  const fallbackAnchor = input.url
    || explicitAnchor
    || (input.file ? `urn:clip:${createHash('sha256').update(input.file.base64).digest('hex').slice(0, 24)}` : '')
    || (input.text ? `urn:text:${createHash('sha256').update(input.text.trim().replace(/\s+/g, ' ')).digest('hex').slice(0, 24)}` : '');
  const dedupeLink = input.url || fallbackAnchor || finalLead.applyUrl || '';
  const dedupeKey = leadKey(finalLead.company, finalLead.role, dedupeLink);

  const data = {
    ...finalLead,
    ownerId: userId,
    scopeKey: userId,
    dedupeKey,
    sourceType: telegram && sourceType(input.url) === 'MANUAL'
      ? 'TELEGRAM_POST' as const
      : input.file && !input.url
        ? 'INSTAGRAM_REEL' as const
        : sourceType(input.url),
    sourceUrl: input.url ?? null,
    rawSourceText: sourceText ?? null,
    deadline: finalLead.deadline ? new Date(finalLead.deadline) : null,
    recruiterEmail: finalLead.recruiterEmail || null,
    linkStatus: 'UNKNOWN' as const,
  };

  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { name: true, profile: true } });
  const match = rank(data, candidateForRank(user.profile));
  const draft = basicDraft(data, user.profile?.fullName || user.name);

  const id = await prisma.$transaction(async tx => {
    const previous = await tx.jobLead.findMany({
      where: {
        ownerId: userId,
        company: { equals: finalLead.company, mode: 'insensitive' },
        role: { equals: finalLead.role, mode: 'insensitive' },
      },
      select: { dedupeKey: true, company: true, role: true, applyUrl: true, sourceUrl: true },
    });
    const resolvedKey = previous.find(j => leadKey(j.company, j.role, j.sourceUrl || j.applyUrl || '') === dedupeKey)?.dedupeKey || dedupeKey;
    const saved = { ...data, dedupeKey: resolvedKey };
    const lead = await tx.jobLead.upsert({
      where: { scopeKey_dedupeKey: { scopeKey: userId, dedupeKey: resolvedKey } },
      create: saved,
      update: saved,
    });
    await tx.queueItem.upsert({
      where: { userId_jobLeadId: { userId, jobLeadId: lead.id } },
      create: { userId, jobLeadId: lead.id, ...match, ...draft },
      update: match,
    });
    return lead.id;
  });

  return { id, aiUsed, warning: aiUsed ? undefined : warning };
}
