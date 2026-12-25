import { excludedFromDiscovery, catalogueMessage } from './cataloguePolicy.js';
import { createHash } from 'node:crypto';
import { applicationDate, employerOpenings, lookupJob, statedDeadline } from './jobLookup.js';
import { env } from '../config/env.js';
import { z } from 'zod';
import { basicDraft, candidateForRank, rank } from './queue.js';
import { leadKey } from './leadKey.js';
import { prisma } from './prisma.js';
import { decryptSecret } from './crypto.js';
import { HttpError } from '../middleware/errorHandler.js';
import { extract, extractFromUrl, leadSchema, webUrl } from './gemini.js';
import {
  canonicalizePublicPostUrl,
  type ApplySearchCandidate,
  fallbackLeadFromSource,
  fetchPublicPostContent,
  isKnownJobPortalUrl,
  isSharedPostUrl,
  pickBestExternalApplyUrl,
  searchApplyUrlCandidates,
} from './publicPost.js';
import { fileSchema, mediaPart, type Part } from './uploads.js';

export const leadExtractTask = 'Extract one hiring opportunity. For unrelated content or missing company or role, leave the missing required fields empty. Summarize the responsibilities in one or two sentences. Copy the explicit application closing date into deadline as YYYY-MM-DD. Never use a posting date, joining date or estimated date. Copy stated experience requirements and compensation including currency, period and whether it is base pay or CTC. Leave missing fields empty. Set applyUrl ONLY to an actual job application portal, company career page, ATS listing, or application form URL found in the content—NEVER put the Instagram Reel, Telegram, X, or LinkedIn feed/post URL itself into applyUrl.';

const placeholderCompanies = new Set(['instagram reel', 'forwarded clip', 'saved lead', 'instagram.com', 't.me', 'linkedin.com', 'x.com', 'twitter.com']);
const placeholderRoles = new Set(['saved hiring reel', 'forwarded hiring clip', 'saved hiring post']);

function isPlaceholderIdentity(company: string, role: string): boolean {
  const c = company.trim().toLowerCase();
  const r = role.trim().toLowerCase();
  return !c || !r || placeholderCompanies.has(c) || placeholderRoles.has(r);
}

const applyUrlPickSchema = z.object({
  applyUrl: z.string().trim().max(2048),
  reason: z.string().trim().max(300).optional(),
});

async function findMatchingOpenApplyUrl(company: string, role: string, sourceUrl?: string | null): Promise<string> {
  try {
    const cleanCompany = company.trim();
    const roleWords = role.toLowerCase().replace(/[^a-z0-9\s]+/g, ' ').split(/\s+/).filter(w => w.length >= 3).slice(0, 4);
    const openLeads = await prisma.jobLead.findMany({
      where: {
        ownerId: null,
        linkStatus: 'OPEN', OR: [{ deadline: null }, { deadline: { gt: new Date() } }],
        company: { contains: cleanCompany, mode: 'insensitive' },
      },
      select: { company: true, role: true, applyUrl: true },
      take: 15,
    });
    for (const candidate of openLeads) {
      if (!candidate.applyUrl || isSharedPostUrl(candidate.applyUrl, sourceUrl)) continue;
      const candRole = candidate.role.toLowerCase();
      const matchedTokens = roleWords.filter(w => candRole.includes(w)).length;
      if (roleWords.length <= 1 ? matchedTokens === 1 : matchedTokens >= Math.min(2, roleWords.length)) {
        return candidate.applyUrl;
      }
    }
  } catch {
    /* Optional DB lookup may be unavailable in isolated tests */
  }
  return '';
}

export async function resolveApplyUrl(params: {
  key?: string;
  company: string;
  role: string;
  location?: string;
  sourceUrl?: string | null;
  sourceText?: string | null;
  extractedApplyUrl?: string | null;
  searchCandidates?: (company: string, role: string, location?: string) => Promise<ApplySearchCandidate[]>;
  findOpenMatch?: (company: string, role: string, sourceUrl?: string | null) => Promise<string>;
}): Promise<string> {
  const { key, company, role, location, sourceUrl, sourceText, extractedApplyUrl } = params;

  const direct = (extractedApplyUrl || '').trim();
  if (direct && webUrl.safeParse(direct).success && !isSharedPostUrl(direct, sourceUrl)) {
    return direct;
  }

  const fromText = pickBestExternalApplyUrl(sourceText, sourceUrl);
  if (fromText && webUrl.safeParse(fromText).success && !isSharedPostUrl(fromText, sourceUrl)) {
    return fromText;
  }

  if (isPlaceholderIdentity(company, role)) return '';

  const openMatch = await (params.findOpenMatch || findMatchingOpenApplyUrl)(company, role, sourceUrl);
  if (openMatch && webUrl.safeParse(openMatch).success && !isSharedPostUrl(openMatch, sourceUrl)) {
    return openMatch;
  }

  const candidates = await (params.searchCandidates || searchApplyUrlCandidates)(company, role, location);
  const validCandidates = candidates.filter(c => webUrl.safeParse(c.url).success && !isSharedPostUrl(c.url, sourceUrl));
  if (!validCandidates.length) return '';

  if (key) {
    try {
      const picked = await extract(
        key,
        [
          'Select the single best real job application URL, ATS listing, or official company career page from candidates matching this company and role.',
          'Prefer direct ATS or job portal URLs (Greenhouse, Lever, Ashby, Workday, SmartRecruiters, LinkedIn Jobs, or official company career pages) over generic blog posts.',
          'Return "" for applyUrl if none of the candidates clearly matches this company and role. NEVER return an Instagram, Telegram, or LinkedIn feed/post URL, and NEVER invent a URL not in candidates.',
        ].join(' '),
        [{ text: JSON.stringify({ company, role, location: location || '', candidates: validCandidates }) }],
        applyUrlPickSchema,
      );
      const chosen = (picked.applyUrl || '').trim();
      if (!chosen) return '';
      const stripSlash = (u: string) => u.replace(/\/+$/, '');
      const matchedCandidate = validCandidates.find(c => stripSlash(c.url) === stripSlash(chosen));
      if (matchedCandidate && !isSharedPostUrl(matchedCandidate.url, sourceUrl)) {
        return matchedCandidate.url;
      }
      return '';
    } catch {
      /* Fall back to strict heuristic below if Gemini verification fails */
    }
  }

  const slug = company.toLowerCase().replace(/[^a-z0-9]+/g, '');
  if (slug.length >= 3) {
    const strict = validCandidates.find(c => {
      const hay = (c.url + ' ' + c.title).toLowerCase().replace(/[^a-z0-9]+/g, '');
      return hay.includes(slug) && isKnownJobPortalUrl(c.url);
    });
    if (strict) return strict.url;
  }
  return '';
}

export function isHeavySocialMediaUrl(url?: string | null): boolean {
  if (!url || !URL.canParse(url)) return false;
  const host = new URL(url).hostname.toLowerCase();
  return /(?:^|\.)(?:instagram\.com|instagr\.am|tiktok\.com|youtube\.com|youtu\.be)$/i.test(host);
}

export function shouldQueueAsyncExtraction(input: { url?: string; text?: string; file?: unknown }): boolean {
  if (!input.url || input.file) return false;
  if (!isHeavySocialMediaUrl(input.url)) return false;
  const captionLen = (input.text || '').replace(input.url, '').trim().length;
  return captionLen < 80;
}

export async function enqueueReelExtractionTask(
  userId: string,
  payload: { url?: string; text?: string; sourceAnchor?: string; telegramChatId?: string },
) {
  const url = payload.url && canonicalizePublicPostUrl(payload.url);
  const content = {
    ...payload, url,
    text: payload.url && url ? payload.text?.replace(payload.url, url) : payload.text,
  };
  const { task, start } = await prisma.$transaction(async tx => {
    // Serialize repeated shares from the same account while a Reel is still pending.
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
    const select = { id: true, status: true, createdAt: true } as const;
    const active = await tx.ingestionTask.findFirst({
      where: {
        userId, taskType: 'REEL_EXTRACT', status: { in: ['PENDING', 'PROCESSING'] },
        payload: { equals: JSON.parse(JSON.stringify(content)) },
      },
      select,
    });
    if (active) return { task: active, start: false };
    // Claim on creation. The Python worker recovers interrupted attempts and unreadable media.
    const task = await tx.ingestionTask.create({
      data: { userId, taskType: 'REEL_EXTRACT', status: 'PROCESSING', payload: content },
      select,
    });
    return { task, start: true };
  });
  if (start) {
    void captureLead(userId, { url, text: content.text }, {
      telegram: Boolean(payload.telegramChatId), sourceAnchor: payload.sourceAnchor, taskId: task.id, receivedAt: task.createdAt,
    }).catch(async () => {
      await prisma.ingestionTask.updateMany({
        where: { id: task.id, status: 'PROCESSING', attempts: 0 },
        data: { status: 'PENDING' },
      });
    }).catch(() => console.warn('[capture] Worker recovery required for task', task.id));
  }
  return task;
}

export async function expandSourceContent(url?: string, initialText?: string, file?: z.infer<typeof fileSchema>, includeMedia = false) {
  let sourceText = initialText;
  let directFetched = false;
  let mediaParts: Part[] = [];
  const needsUrlExpansion = Boolean(url && !file && (!sourceText || sourceText.replace(url, '').trim().length < 80));
  if (needsUrlExpansion && url) {
    const content = await fetchPublicPostContent(url, { includeMedia, enableYtDlp: false });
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

export async function enrichSharedLead(
  lead: z.infer<typeof leadSchema>, sourceUrl?: string | null, sourceText?: string | null, key?: string,
) {
  const found = await lookupJob({ ...lead, sourceUrl, sourceText, extractedApplyUrl: lead.applyUrl },
    { catalogue: findMatchingOpenApplyUrl, boards: employerOpenings });
  const extra = found && key && (!found.eligibility || !found.experienceText || !found.deadline)
    ? await extract(key, leadExtractTask + ' Use only this job page. Never infer dates from posting dates.',
        [{ text: found.details }], leadSchema).catch(() => null)
    : null;
  const original = pickBestExternalApplyUrl(sourceText, sourceUrl) || sourceUrl || '';
  const direct = isKnownJobPortalUrl(original) && webUrl.safeParse(original).success ? original : '';
  const deadline = found?.deadline ?? statedDeadline(sourceText || '') ?? applicationDate(lead.deadline)
    ?? (extra?.deadline && found?.details.includes(extra.deadline) ? applicationDate(extra.deadline) : null);
  return {
    company: found?.company || lead.company, role: found?.role || lead.role,
    location: found?.location || extra?.location || lead.location,
    workMode: found && found.workMode !== 'UNKNOWN' ? found.workMode : extra && extra.workMode !== 'UNKNOWN' ? extra.workMode : lead.workMode,
    experienceLevel: found && found.experienceLevel !== 'UNKNOWN' ? found.experienceLevel : extra && extra.experienceLevel !== 'UNKNOWN' ? extra.experienceLevel : lead.experienceLevel,
    experienceText: found?.experienceText || extra?.experienceText || lead.experienceText,
    eligibility: found?.eligibility || extra?.eligibility || lead.eligibility,
    compensation: found?.compensation || extra?.compensation || lead.compensation,
    summary: extra?.summary || found?.summary || lead.summary,
    skills: [...new Set([...lead.skills, ...(found?.skills ?? []), ...(extra?.skills ?? [])])].slice(0, 100),
    recruiterEmail: lead.recruiterEmail || found?.recruiterEmail || extra?.recruiterEmail || null,
    minYearsExp: found?.minYearsExp, maxYearsExp: found?.maxYearsExp, postedAt: found?.postedAt ?? undefined,
    deadline, applyUrl: found?.applyUrl || direct,
    rawSourceText: [sourceText?.split('\n\nVerified listing: ')[0], found && 'Verified listing: ' + found.applyUrl + '\n' + found.details].filter(Boolean).join('\n\n') || null,
    lastVerifiedAt: found ? new Date() : undefined,
    linkStatus: found?.closed || (deadline && deadline <= new Date()) ? 'EXPIRED' as const : found ? 'OPEN' as const : 'UNKNOWN' as const,
  };
}

export async function captureLead(
  userId: string,
  input: z.infer<typeof captureSchema>,
  options: boolean | { telegram?: boolean; sourceAnchor?: string; taskId?: string; receivedAt?: Date } = false,
): Promise<CaptureResult> {
  const receivedAt = (typeof options === 'object' && options.receivedAt) || new Date();
  const telegram = typeof options === 'boolean' ? options : Boolean(options.telegram);
  const explicitAnchor = typeof options === 'object' ? options.sourceAnchor : undefined;

  let key = '';
  let warning: string | undefined;
  try {
    key = await userKey(userId);
  } catch (err) {
    warning = err instanceof HttpError ? err.message : 'Gemini key not connected; saved with basic extraction.';
  }

  const taskId = typeof options === 'object' ? options.taskId : undefined;
  const expanded = await expandSourceContent(input.url, input.text, input.file, Boolean(taskId && key));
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
  const mergedCompany = parsed?.company || fallback.company;
  const mergedRole = parsed?.role || fallback.role;
  const mergedLocation = parsed?.location || fallback.location;
  const finalLead = await enrichSharedLead({
    company: mergedCompany,
    role: mergedRole,
    location: mergedLocation,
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
  }, input.url, sourceText, key);
  if (taskId && isPlaceholderIdentity(finalLead.company, finalLead.role)) {
    throw new Error('Reel needs media extraction by the worker.');
  }

  if (excludedFromDiscovery(finalLead)) throw new HttpError(422, catalogueMessage);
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
      create: { ...saved, createdAt: receivedAt },
      update: { ...saved, deadline: saved.deadline ?? undefined, applyUrl: saved.applyUrl || undefined },
    });
    await tx.queueItem.upsert({
      where: { userId_jobLeadId: { userId, jobLeadId: lead.id } },
      create: { userId, jobLeadId: lead.id, ...match, ...draft },
      update: match,
    });
    if (taskId) {
      const completed = await tx.ingestionTask.updateMany({
        where: { id: taskId, userId, status: 'PROCESSING', attempts: 0 },
        data: { status: 'COMPLETED', resultLeadId: lead.id, errorMessage: null },
      });
      if (!completed.count) throw new Error('Task ownership changed.');
    }
    return lead.id;
  });

  void import('./matchAlerts.js').then(({ matchAlerts }) => matchAlerts(userId))
    .catch(() => console.warn('[capture] Match alert deferred'));
  return { id, aiUsed, warning: aiUsed ? undefined : warning };
}
