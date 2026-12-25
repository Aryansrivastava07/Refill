import { excludedFromDiscovery, catalogueMessage } from '../lib/cataloguePolicy.js';
import express, { Router } from 'express';
import { env } from '../config/env.js';
import { answerApplicationQuestion } from '../lib/applyAssistant.js';
import { captureLead, captureSchema, enqueueReelExtractionTask, expandSourceContent, extractLeadFromContent, enrichSharedLead, shouldQueueAsyncExtraction, userKey } from '../lib/capture.js';
import { buildCandidateEmbeddingText, generateEmbedding, toPgVectorLiteral } from '../lib/embeddings.js';
import { verifyTailoredCv } from '../lib/cvVerifier.js';
import { buildCanonicalLatexPreview, checkAtsParseability } from '../lib/atsChecker.js';
import { fallbackLeadFromSource, isSharedPostUrl } from '../lib/publicPost.js';
import { syncFreshJobs } from '../lib/freshJobs.js';
import { duplicateIndex } from '../lib/opportunities.js';
import { jobDetails } from '../lib/jobDetails.js';
import { leadKey } from '../lib/leadKey.js';
import { mergeCandidateSkill, rank } from '../lib/matching.js';
import { basicDraft, candidateForRank, resolveKey, syncUserQueue, wakeSnoozed } from '../lib/queue.js';
import { availableForMatching, currentRecommendations, eligibleQueueItems, morningSelection, queueOrder, reassess } from '../lib/morningQueue.js';
import { findReferralContacts } from '../lib/referralFinder.js';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { encryptSecret } from '../lib/crypto.js';
import { candidateSchema, editableProfileSchema, extract, webUrl } from '../lib/gemini.js';
import { fileSchema, resumePart } from '../lib/uploads.js';
import { handle, HttpError } from '../middleware/errorHandler.js';
import { requireUser } from './auth.js';

import { marketplace } from './marketplace.js';
import { career } from './career.js';
import { chat } from './chat.js';
import { applications } from './applications.js';
import { extensionSettings } from './extension.js';
import { integrations } from './integrations.js';
export const workspace = Router();
workspace.use(requireUser);
workspace.use('/marketplace', marketplace);
workspace.use('/career', career);
workspace.use('/chat',chat);
workspace.use(applications);
workspace.use('/integrations/extension', extensionSettings);
workspace.use('/integrations', integrations);
const body = express.json({ limit: '6mb' });
const aiLimit = rateLimit({ windowMs: 60000, limit: 10, keyGenerator: (_req, res) => res.locals.user.id, message: { error: 'Please wait a minute before parsing another item.' } });
const keyResponse = { geminiKeyLast4: true } as const;
workspace.put('/key', express.json({ limit: '2kb' }), handle(async (req, res) => {
  const { key } = z.object({
    key: z.string().trim().min(16).max(1024).regex(/^[\w.-]+$/, 'Paste the Gemini API key from Google AI Studio without quotes or spaces.'),
  }).parse(req.body);
  const { encrypted, last4 } = encryptSecret(key);
  res.json(await prisma.user.update({ where: { id: res.locals.user.id }, data: { geminiApiKeyEnc: encrypted, geminiKeyLast4: last4 }, select: keyResponse }));
}));
workspace.delete('/key', handle(async (_req, res) => {
  res.json(await prisma.user.update({ where: { id: res.locals.user.id }, data: { geminiApiKeyEnc: null, geminiKeyLast4: null }, select: keyResponse }));
}));
const profileView = { allowStretch: true, allowAdjacentRoles: true, onsiteCities: true, parsedJson: true, resumeFileName: true, updatedAt: true } as const;
function profileData(parsed: z.infer<typeof candidateSchema>) {
  const { projects: _, rawResumeText: _transcript, ...fields } = parsed;
  return { ...fields, parsedJson: parsed };
}
async function persistCandidateEmbedding(userId: string, apiKey?: string) {
  try {
    const row = await prisma.candidateProfile.findUnique({
      where: { userId },
      select: {
        targetRoles: true,
        experienceLevel: true,
        yearsOfExperience: true,
        skills: true,
        workModes: true,
        location: true,
        parsedJson: true,
      },
    });
    if (!row) return;
    const text = buildCandidateEmbeddingText(row);
    const vec = await generateEmbedding(text, apiKey);
    if (!vec) return;
    const vecLiteral = toPgVectorLiteral(vec);
    await prisma.$executeRaw`
      UPDATE "CandidateProfile"
      SET "embedding" = ${vecLiteral}::vector
      WHERE "userId" = ${userId}
    `;
  } catch (err) {
    console.error('Candidate embedding sync skipped:', err);
  }
}
workspace.get('/profile', handle(async (_req, res) => {
  res.json(await prisma.candidateProfile.findUnique({ where: { userId: res.locals.user.id }, select: profileView }));
}));
const profileEdit = z.object({
  allowStretch: z.boolean().optional(),
  allowAdjacentRoles: z.boolean().optional(),
  onsiteCities: z.array(z.string().trim().min(1).max(100)).max(50).optional(),
  parsed: editableProfileSchema.extend({ rawResumeText: candidateSchema.shape.rawResumeText }),
  updatedAt: z.string().datetime().nullable(),
}).strict();
workspace.put('/profile', body, handle(async (req, res) => {
  const input = z.union([profileEdit, editableProfileSchema]).parse(req.body);
  const userId = res.locals.user.id;
  let profile;
  if ('parsed' in input && input.updatedAt === null) {
    const { parsed, updatedAt, ...preferences } = input;
    const data = { ...preferences, ...profileData(parsed), rawResumeText: input.parsed.rawResumeText };
    const [created] = await prisma.candidateProfile.createManyAndReturn({ data: { userId, ...data }, skipDuplicates: true, select: profileView });
    if (!created) throw new HttpError(409, 'A profile already exists. Reload the page to edit it.');
    profile = created;
  } else if ('parsed' in input) {
    const { parsed, updatedAt, ...preferences } = input;
    const [updated] = await prisma.candidateProfile.updateManyAndReturn({
      where: { userId, updatedAt: new Date(updatedAt!) },
      data: { ...preferences, ...profileData(parsed), rawResumeText: parsed.rawResumeText }, select: profileView,
    });
    if (!updated) throw new HttpError(409, 'Your profile changed since you opened it. Reload the page to edit the latest version.');
    profile = updated;
  } else {
    const existing = await prisma.candidateProfile.findUnique({ where: { userId }, select: { rawResumeText: true } });
    const data = profileData({ ...input, rawResumeText: existing?.rawResumeText ?? '' });
    profile = await prisma.candidateProfile.upsert({ where: { userId }, create: { userId, ...data }, update: data, select: profileView });
  }
  await persistCandidateEmbedding(userId, await userKey(userId).catch(() => undefined));
  await syncUserQueue(userId);
  res.json(profile);
}));

const resumeInput = z.union([z.object({ text: z.string().min(1).max(100000).refine(s => !!s.trim()) }).strict(), z.object({ file: fileSchema }).strict()]);
function saveResume(userId: string, input: z.infer<typeof resumeInput>) {
  const data = 'file' in input
    ? { name: input.file.name, content: Buffer.from(input.file.base64, 'base64') }
    : { name: 'resume.txt', content: Buffer.from(input.text, 'utf8') };
  return prisma.savedResume.upsert({ where: { userId }, create: { userId, ...data }, update: data, select: { name: true } });
}
workspace.get('/resume', handle(async (_req, res) => {
  res.json(await prisma.savedResume.findUnique({ where: { userId: res.locals.user.id }, select: { name: true } }));
}));
workspace.get('/resume/download', handle(async (_req, res) => {
  const resume = await prisma.savedResume.findUnique({ where: { userId: res.locals.user.id } });
  if (!resume) throw new HttpError(404, 'Save a resume first.');
  res.attachment(resume.name.replace(/[\\/\x00-\x1f\x7f]/g, '_')).send(Buffer.from(resume.content));
}));
workspace.put('/resume', body, handle(async (req, res) => {
  const input = resumeInput.parse(req.body);
  if ('file' in input) await resumePart(input.file);
  res.json(await saveResume(res.locals.user.id, input));
}));
workspace.post('/profile', aiLimit, body, handle(async (req, res) => {
  const input = resumeInput.parse(req.body);
  const userId = res.locals.user.id;
  const key = await userKey(userId);
  const part = 'file' in input ? await resumePart(input.file) : { text: input.text };
  const parsed = await extract(key, 'Parse this candidate resume. Transcribe its readable text into rawResumeText. For unrelated content leave all fields empty.', [part], candidateSchema);
  if (!(parsed.fullName || parsed.skills.length || parsed.projects.length || parsed.email)) throw new HttpError(422, 'No candidate details were found in this resume.');
  const data = { ...profileData(parsed), rawResumeText: 'text' in part ? part.text : parsed.rawResumeText, resumeFileName: 'file' in input ? input.file.name : null };
  const [saved] = await prisma.$transaction([
    prisma.candidateProfile.upsert({ where: { userId }, create: { userId, ...data }, update: data, select: profileView }),
    saveResume(userId, input),
  ]);
  if ('file' in input && /\.pdf$/i.test(input.file.name)) {
    const resume={name:input.file.name,content:Buffer.from(input.file.base64,'base64')};
    await prisma.applicationResume.upsert({where:{userId_slot:{userId,slot:1}},create:{userId,slot:1,...resume},update:resume});
  }
  await persistCandidateEmbedding(userId, key);
  await syncUserQueue(userId);
  res.json(saved);
}));
workspace.post('/profile/skills', express.json({ limit: '4kb' }), handle(async (req, res) => {
  const { skill, leadId } = z.object({
    skill: z.string().trim().min(1).max(80),
    leadId: z.string().trim().min(1).max(128).optional(),
  }).strict().parse(req.body);
  const userId = res.locals.user.id;
  const current = await prisma.candidateProfile.findUnique({
    where: { userId },
    select: { id: true, skills: true, parsedJson: true },
  });
  if (!current) throw new HttpError(409, 'Add your resume in Profile & Resume first before saving skills.');

  const parsedObj = current.parsedJson && typeof current.parsedJson === 'object'
    ? ({ ...(current.parsedJson as Record<string, unknown>) })
    : {};
  const existingParsedSkills = Array.isArray(parsedObj.skills)
    ? parsedObj.skills.filter((s): s is string => typeof s === 'string')
    : [];
  const mergedTop = mergeCandidateSkill(current.skills, skill);
  const mergedJson = mergeCandidateSkill(existingParsedSkills.length ? existingParsedSkills : current.skills, skill);
  const added = mergedTop.added || mergedJson.added;
  const nextSkills = mergedTop.added ? mergedTop.skills : mergedJson.skills;
  const nextParsed = { ...parsedObj, skills: nextSkills };

  const saved = added
    ? await prisma.candidateProfile.update({
        where: { userId },
        data: { skills: nextSkills, parsedJson: nextParsed },
        select: profileView,
      })
    : await prisma.candidateProfile.findUniqueOrThrow({ where: { userId }, select: profileView });

  if (added) {
    const key = await userKey(userId).catch(() => undefined);
    void persistCandidateEmbedding(userId, key);
    await syncUserQueue(userId, { skipAi: true });
  }

  const updatedLeadRow = leadId
    ? await prisma.queueItem.findFirst({ where: { userId, jobLeadId: leadId }, select: leadSelect })
    : null;
  const updatedLead = updatedLeadRow
    ? {
        ...reassess(updatedLeadRow, candidateForRank(await prisma.candidateProfile.findUnique({ where: { userId } })), new Date()),
        jobLead: jobDetails(updatedLeadRow.jobLead),
      }
    : null;

  res.json({ profile: saved, added, updatedLead });
}));
const cvResponseSchema = z.object({
  cv: z.string().trim().min(1).max(40000),
  assessment: z.string().trim().min(1).max(2000),
  suggestions: z.array(z.string().min(1).max(1500)).max(8).default([]),
  changelog: z.object({
    added: z.array(z.string().trim().min(1).max(400)).max(10).default([]),
    modified: z.array(z.string().trim().min(1).max(400)).max(10).default([]),
    omitted: z.array(z.string().trim().min(1).max(400)).max(10).default([]),
  }).default({ added: [], modified: [], omitted: [] }),
  structured: z.object({
    fullName: z.string().trim().max(160).default(''),
    headline: z.string().trim().max(200).default(''),
    contactLine: z.array(z.string().trim().min(1).max(200)).max(8).default([]),
    summary: z.string().trim().max(1500).default(''),
    skillGroups: z.array(z.object({
      label: z.string().trim().min(1).max(80),
      skills: z.array(z.string().trim().min(1).max(80)).max(30).default([]),
    })).max(8).default([]),
    sections: z.array(z.object({
      title: z.string().trim().min(1).max(120),
      items: z.array(z.object({
        heading: z.string().trim().max(200).default(''),
        subheading: z.string().trim().max(200).default(''),
        dateOrMeta: z.string().trim().max(120).default(''),
        location: z.string().trim().max(120).default(''),
        bullets: z.array(z.string().trim().min(1).max(600)).max(12).default([]),
      })).max(20).default([]),
    })).max(10).default([]),
  }),
});
const placeholderValue = /^(?:unknown|unspecified|n\/?a|none|null|not\s+(?:specified|provided|disclosed|available))$/i;

function cleanCvString(value: string) {
  const trimmed = value.trim();
  return placeholderValue.test(trimmed) ? '' : trimmed;
}

function sanitizeCvResult(result: z.input<typeof cvResponseSchema> | z.output<typeof cvResponseSchema>) {
  const s = result.structured || {};
  const structured = {
    fullName: cleanCvString(s.fullName || ''),
    headline: cleanCvString(s.headline || ''),
    contactLine: (s.contactLine || []).map(cleanCvString).filter(Boolean),
    summary: cleanCvString(s.summary || ''),
    skillGroups: (s.skillGroups || [])
      .map(g => ({
        label: cleanCvString(g.label),
        skills: (g.skills || []).map(cleanCvString).filter(Boolean),
      }))
      .filter(g => g.label && g.skills.length > 0),
    sections: (s.sections || [])
      .map(sec => ({
        title: cleanCvString(sec.title),
        items: (sec.items || [])
          .map(item => ({
            heading: cleanCvString(item.heading || ''),
            subheading: cleanCvString(item.subheading || ''),
            dateOrMeta: cleanCvString(item.dateOrMeta || ''),
            location: cleanCvString(item.location || ''),
            bullets: (item.bullets || []).map(cleanCvString).filter(Boolean),
          }))
          .filter(item => item.heading || item.subheading || item.dateOrMeta || item.location || item.bullets.length > 0),
      }))
      .filter(sec => sec.title && sec.items.length > 0),
  };

  const cv = result.cv
    .split(/\r?\n/)
    .map(line => line.replace(/\b(?:UNKNOWN|Unspecified)\b\s*[|·•-]?\s*/g, '').replace(/\s*[|·]\s*$/g, '').trimEnd())
    .filter(line => !placeholderValue.test(line.trim()))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return {
    cv: cv || result.cv,
    assessment: result.assessment,
    suggestions: result.suggestions || [],
    changelog: {
      added: result.changelog?.added || [],
      modified: result.changelog?.modified || [],
      omitted: result.changelog?.omitted || [],
    },
    structured,
  };
}

workspace.post('/cv', aiLimit, express.json({ limit: '2kb' }), handle(async (req, res) => {
  const { jobId } = z.object({ jobId: z.string().min(1).max(128).optional() }).strict().parse(req.body);
  const userId = res.locals.user.id;
  const profile = await prisma.candidateProfile.findUnique({
    where: { userId },
    select: {
      parsedJson: true, fullName: true, email: true, phone: true, location: true, linkedinUrl: true, githubUrl: true,
      portfolioUrl: true, experienceLevel: true, yearsOfExperience: true, targetRoles: true, skills: true, workModes: true, rawResumeText: true,
    },
  });
  const rawCandidate = (profile?.parsedJson as Record<string, unknown> | null) || (profile && (profile.fullName || profile.skills?.length || profile.rawResumeText || profile.email) ? {
    fullName: profile.fullName, email: profile.email, phone: profile.phone, location: profile.location,
    linkedinUrl: profile.linkedinUrl, githubUrl: profile.githubUrl, portfolioUrl: profile.portfolioUrl,
    experienceLevel: profile.experienceLevel, yearsOfExperience: profile.yearsOfExperience,
    targetRoles: profile.targetRoles, skills: profile.skills, workModes: profile.workModes,
    projects: [], rawResumeText: profile.rawResumeText,
  } : null);
  if (!rawCandidate) throw new HttpError(409, 'Add your resume in Profile & Resume first.');
  const candidate = Object.fromEntries(
    Object.entries(rawCandidate).flatMap(([k, v]) => {
      if (v == null || v === '' || (typeof v === 'string' && placeholderValue.test(v.trim()))) return [];
      if (Array.isArray(v)) {
        const cleaned = v.filter(item => typeof item !== 'string' || !placeholderValue.test(item.trim()));
        return cleaned.length ? [[k, cleaned]] : [];
      }
      return [[k, v]];
    }),
  );
  const job = jobId ? await prisma.jobLead.findFirst({ where: { id: jobId, OR: [{ ownerId: userId }, { ownerId: null }] },
    select: { role: true, company: true, location: true, workMode: true, skills: true, summary: true, compensation: true, eligibility: true, rawSourceText: true, experienceLevel: true, experienceText: true } }) : null;
  if (jobId && !job) throw new HttpError(404, 'Job unavailable.');
  const aiKey = await userKey(userId);
  const basePrompt = [
    'Build a tailored, ATS-ready professional CV for this candidate. Put the candidate person name (not job title) in structured.fullName and role title in structured.headline.',
    'NEVER write "UNKNOWN", "Unspecified", "N/A", "None", or "null" anywhere in `cv` or `structured`—if any field (location, headline, dates, link, grade) is missing or unknown, omit it completely or use an empty string "".',
    'IMMUTABLE RULES: Preserve Education (degree, institution, dates, grades) and Experience facts (employers, job titles, employment dates) exactly as stated—never alter them and NEVER put Education or Experience-duration/years-of-experience gaps in `suggestions`.',
    'TAILORING RULES: When a job is provided, tailor `cv` and `structured` directly for that role: (1) include only candidate-supported skills in `skillGroups` and bullets. Put missing job skills only in suggestions as learning opportunities so the CV reflects the job requirements; (2) reorder or prioritize the most relevant projects and experience bullets first (reverse-chronological order for experience); (3) trim or omit low-relevance items only if needed for clarity.',
    'CHANGELOG & SUGGESTIONS: Populate `changelog.added` with every skill/keyword/detail added to the CV (noting when a newly added skill should be verified by the candidate before submitting), `changelog.modified` with summary/bullet/ordering edits made, and `changelog.omitted` with anything condensed or omitted. In `suggestions`, only include optional actionable improvements the candidate can still decide on (never immutable education or years-of-experience dates). Return an empty `suggestions` array if no extra edits are needed.',
  ].join(' ');
  const baseParts = [{ text: JSON.stringify({ candidate, job: job ? { ...job, rawSourceText: job.rawSourceText?.slice(0, 6000) || null } : null }) }];
  const canonicalFacts = {
    skills: profile?.skills || [],
    yearsOfExperience: profile?.yearsOfExperience ?? null,
    rawResumeText: profile?.rawResumeText ?? null,
    parsedJson: profile?.parsedJson ?? candidate,
  };

  let finalCv = sanitizeCvResult(await extract(aiKey, basePrompt, baseParts, cvResponseSchema));
  let verification = verifyTailoredCv(finalCv.structured, canonicalFacts);
  const initialErrors = verification.violations.filter(v => v.severity === 'ERROR');
  if (initialErrors.length > 0) {
    try {
      const retryPrompt = `${basePrompt} CORRECTION REQUIRED: Fix these factual errors in your draft without altering canonical profile facts: ${initialErrors.map(v => `[${v.field}: "${v.claimed}" - ${v.reason}]`).join('; ')}`;
      const retried = sanitizeCvResult(await extract(aiKey, retryPrompt, baseParts, cvResponseSchema));
      const retriedVerification = verifyTailoredCv(retried.structured, canonicalFacts);
      const retriedErrors = retriedVerification.violations.filter(v => v.severity === 'ERROR').length;
      if (retriedVerification.passed || retriedErrors < initialErrors.length) {
        finalCv = retried;
        verification = retriedVerification;
      }
    } catch {
      /* Surface the existing verification report if corrective retry fails */
    }
  }

  const atsReport = checkAtsParseability({
    structured: finalCv.structured,
    plainText: finalCv.cv,
    latexSource: buildCanonicalLatexPreview(finalCv.structured),
    targetSkills: job?.skills || [],
  });

  res.json({ ...finalCv, verification, atsReport });
}));
const leadSelect = {
  receipt: true, outcome: true, emailDispatch: true, status: true, appliedAt: true, matchScore: true, matchReason: true, coldEmailSubject: true, coldEmailBody: true, referralDmBody: true,
  jobLead: { select: {
    createdAt: true, ownerId: true, postedAt: true, discoveryExcluded: true, boardKey: true, rawSourceText: true, summary: true, experienceText: true, compensation: true,
    isIndiaEligible: true, normalizedRole: true, minYearsExp: true, maxYearsExp: true, salaryMinLpa: true, salaryMaxLpa: true,
    id: true, company: true, role: true, location: true, sourceType: true, sourceUrl: true, applyUrl: true, skills: true,
    linkStatus: true, attribution: true, eligibility: true, deadline: true, recruiterEmail: true, workMode: true, experienceLevel: true,
  } },
} as const;
workspace.get('/leads/:id/source', handle(async (req, res) => {
  const item = await prisma.queueItem.findUnique({
    where: { userId_jobLeadId: { userId: res.locals.user.id, jobLeadId: String(req.params.id) } },
    select: { jobLead: { select: { rawSourceText: true } } },
  });
  if (!item) throw new HttpError(404, 'Lead not found.');
  res.json({ text: item.jobLead.rawSourceText || '' });
}));
workspace.get('/hiring-posts', handle(async (_req, res) => {
  const firstSeenAt = { gte: new Date(Date.now() - 30 * 86400000) };
  const [linkedin, telegram] = await Promise.all([
    prisma.discoveryObservation.findMany({
      where: { channel: 'hidden:linkedin', firstSeenAt },
      orderBy: { firstSeenAt: 'desc' }, take: 80,
    }),
    // Only public crawler observations. Private forwards never enter this table.
    prisma.discoveryObservation.findMany({
      where: { channel: { startsWith: 'telegram:' }, firstSeenAt, decision: 'canonical_candidate' },
      orderBy: { firstSeenAt: 'desc' }, take: 300,
    }),
  ]);
  res.json([...linkedin, ...telegram].flatMap(({ url, firstSeenAt, payload, channel }) => {
    const post = z.object({ title: z.string(), description: z.string() }).safeParse(payload);
    if (!post.success) return [];
    const { title, description } = post.data;
    if (excludedFromDiscovery({ role: title, rawSourceText: description })) return [];
    if (channel.startsWith('telegram:')) {
      if (!/^https:\/\/t\.me\/\w+\/\d+$/.test(url)) return [];
      const text = title + ' ' + description;
      if (!/\b(founder|cofounder|engineering manager|recruiter|talent acquisition)\b/i.test(text) ||
          !/\b(hiring|join (our|my) team|open positions?)\b/i.test(text) ||
          /\b(no longer hiring|not hiring|position filled|applications closed)\b/i.test(text)) return [];
    } else if (!/^https:\/\/(?:[a-z]+\.)?linkedin\.com\/posts\//i.test(url)) return [];
    return [{ url, firstSeenAt, title, description: description.slice(0, 1500) }];
  }).sort((a,b) => b.firstSeenAt.getTime() - a.firstSeenAt.getTime()).slice(0, 80));
}));

workspace.get('/leads', handle(async (req, res) => {
  const userId = res.locals.user.id;
  const home = req.query.view === 'home';
  const morning = req.query.view === 'morning';
  const social = req.query.view === 'social';
  const applied = req.query.view === 'applied';
  const picked = req.query.view === 'picked';
  const review = req.query.view === 'review';
  const now = new Date();
  await wakeSnoozed(userId);
  if (home) await syncFreshJobs(userId, new Date(now.getTime() - 7 * 86400000), now, true);
  const missed = req.query.view === 'missed';
  const active = { linkStatus: { not: 'EXPIRED' as const }, OR: [{ deadline: null }, { deadline: { gt: now } }] };
  const where = home ? { userId, historyHidden: false, OR: [
    { status: 'APPLIED' as const },
    { status: { in: ['QUEUED', 'PICKED'] as ('QUEUED' | 'PICKED')[] }, jobLead: active },
  ] } : missed ? {
    userId, historyHidden: false, status: { notIn: ['APPLIED', 'SKIPPED'] as ('APPLIED' | 'SKIPPED')[] },
    jobLead: { OR: [{ deadline: { lte: now } }, { linkStatus: 'EXPIRED' as const }] },
  } : social ? { userId, historyHidden: false, jobLead: { ...active, ownerId: userId } }
    : picked ? { userId, jobLead: active, status: 'PICKED' as const }
    : applied ? { userId, status: 'APPLIED' as const, historyHidden: false }
    : morning || review ? eligibleQueueItems(userId, now)
    : { userId, historyHidden: false, jobLead: active };
  let rows = await prisma.queueItem.findMany({
    where,
    select: leadSelect,
    orderBy: missed ? [{ jobLead: { deadline: { sort: 'desc', nulls: 'last' } } }] : applied ? [{ appliedAt: 'desc' }, { updatedAt: 'desc' }] : queueOrder,
  });
  const profile = await prisma.candidateProfile.findUnique({ where: { userId } });
  const candidate = candidateForRank(profile);
  const history = missed || social || applied || picked;
  const hasLegacyScore = rows.some(item => item.status === 'QUEUED' && !item.emailDispatch &&
    /\bSkills \d+\/50\b/.test(item.matchReason || '') && availableForMatching(item.jobLead, now));
  if (!history && !home && profile && (!rows.length || hasLegacyScore)) {
    await syncUserQueue(userId, { skipAi: true });
    rows = await prisma.queueItem.findMany({ where, select: leadSelect, orderBy: queueOrder });
  }

  // Saved items remain accessible even if a later profile edit disqualifies them.
  const results = home ? rows.map(row => reassess(row, candidate, now))
    .filter(row => row.status !== 'QUEUED' || row.jobLead.ownerId || row.decision === 'eligible')
    : history ? rows.map(row => reassess(row, candidate, now))
    : review ? rows.filter(row => availableForMatching(row.jobLead, now))
        .map(row => reassess(row, candidate, now)).filter(row => row.decision === 'review')
    : currentRecommendations(rows, candidate, now);
  const selected = morning ? morningSelection(results) : results;
  const plan = await prisma.careerPlan.findUnique({ where: { userId }, select: { followUpDays: true } });
  const duplicates = duplicateIndex(home ? rows : await prisma.queueItem.findMany({
    where: { userId, historyHidden: false },
    select: { status: true, jobLead: { select: {
      id: true, company: true, role: true, location: true, sourceType: true, applyUrl: true,
    } } },
  }));
  res.json(selected.map(item => ({ ...item, followUpDays: plan?.followUpDays ?? 5, duplicate: duplicates(item.jobLead.id, item.jobLead), jobLead: jobDetails(item.jobLead) })));
}));
workspace.post('/answer-question', aiLimit, express.json({ limit: '24kb' }), handle(async (req, res) => {
  res.json(await answerApplicationQuestion(res.locals.user.id, req.body));
}));
workspace.post('/leads/refresh', handle(async (_req, res) => {
  await syncUserQueue(res.locals.user.id);
  res.sendStatus(204);
}));
const saveSearchListingSchema = z.union([
  z.object({ jobLeadId: z.string().min(1).max(128) }).strict(),
  z.object({
    listing: z.object({
      company: z.string().trim().min(1).max(250),
      role: z.string().trim().min(1).max(250),
      location: z.string().trim().max(250).default('Remote'),
      sourceType: z.enum(['GREENHOUSE', 'LEVER', 'ASHBY', 'HIMALAYAS', 'REMOTIVE', 'MANUAL']).default('MANUAL'),
      workMode: z.enum(['REMOTE', 'HYBRID', 'ONSITE', 'UNKNOWN']).default('UNKNOWN'),
      experienceLevel: z.enum(['INTERN', 'FRESHER', 'JUNIOR', 'MID', 'SENIOR', 'STAFF', 'UNKNOWN']).default('UNKNOWN'),
      skills: z.array(z.string().trim().min(1).max(100)).max(50).default([]),
      summary: z.string().trim().max(4000).nullish(),
      compensation: z.string().trim().max(300).nullish(),
      experienceText: z.string().trim().max(300).nullish(),
      deadline: z.string().datetime().nullish(),
      minYearsExp: z.number().min(0).max(100).nullish(),
      maxYearsExp: z.number().min(0).max(100).nullish(),
      applyUrl: webUrl,
      sourceUrl: webUrl.nullish(),
      attribution: z.string().trim().max(100).nullish(),
    }).strict(),
  }).strict(),
]);
workspace.post('/leads/save', express.json({ limit: '16kb' }), handle(async (req, res) => {
  const input = saveSearchListingSchema.parse(req.body);
  const userId = res.locals.user.id;
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { name: true, profile: true, geminiApiKeyEnc: true } });

  const source = 'jobLeadId' in input
    ? await prisma.jobLead.findFirst({ where: { id: input.jobLeadId, ownerId: null, linkStatus: 'OPEN', OR: [{ deadline: null }, { deadline: { gt: new Date() } }] } })
    : null;
  if ('jobLeadId' in input && !source) throw new HttpError(404, 'Open job not found.');

  const item = source
    ? {
        company: source.company,
        role: source.role,
        location: source.location,
        sourceType: source.sourceType,
        workMode: source.workMode,
        experienceLevel: source.experienceLevel,
        skills: source.skills,
        summary: source.summary,
        compensation: source.compensation,
        experienceText: source.experienceText,
        minYearsExp: source.minYearsExp,
        maxYearsExp: source.maxYearsExp,
        rawSourceText: source.rawSourceText,
        eligibility: source.eligibility,
        deadline: source.deadline,
        recruiterEmail: source.recruiterEmail,
        applyUrl: source.applyUrl,
        sourceUrl: source.sourceUrl ?? source.applyUrl,
        attribution: source.attribution ?? 'Open roles',
      }
    : {
        ...('listing' in input ? input.listing : null)!,
        rawSourceText: ('listing' in input ? input.listing.summary : null) ?? null,
        eligibility: ('listing' in input ? input.listing.location : null) || null,
        deadline: 'listing' in input && input.listing.deadline ? new Date(input.listing.deadline) : null,
        recruiterEmail: null,
        attribution: ('listing' in input ? input.listing.attribution : null) ?? 'Web search',
      };

  if (excludedFromDiscovery(item)) throw new HttpError(422, catalogueMessage);
  if (item.deadline && item.deadline <= new Date()) throw new HttpError(410, 'Applications have closed.');
  const requirements = {
    minYearsExp: item.minYearsExp, maxYearsExp: item.maxYearsExp,
    postedAt: source?.postedAt, isIndiaEligible: source?.isIndiaEligible,
    workMode: item.workMode, experienceLevel: item.experienceLevel,
  };
  const dedupeKey = leadKey(item.company, item.role, item.applyUrl);
  const savedLead = await prisma.jobLead.upsert({
    where: { scopeKey_dedupeKey: { scopeKey: userId, dedupeKey } },
    create: {
      createdAt: source?.createdAt,
      ownerId: userId,
      scopeKey: userId,
      dedupeKey,
      sourceType: item.sourceType,
      sourceUrl: item.sourceUrl ?? item.applyUrl,
      applyUrl: item.applyUrl,
      company: item.company,
      role: item.role,
      location: item.location || 'Unspecified',
      ...requirements,
      skills: item.skills,
      summary: item.summary ?? null,
      compensation: item.compensation ?? null,
      experienceText: item.experienceText ?? null,
      rawSourceText: item.rawSourceText ?? null,
      eligibility: item.eligibility ?? null,
      deadline: item.deadline ?? null,
      recruiterEmail: item.recruiterEmail ?? null,
      attribution: item.attribution,
      linkStatus: 'OPEN',
    },
    update: {
      ...requirements,
      recruiterEmail: item.recruiterEmail ?? undefined,
      deadline: item.deadline ?? undefined,
      summary: item.summary ?? undefined,
      compensation: item.compensation ?? undefined,
      experienceText: item.experienceText ?? undefined,
      rawSourceText: item.rawSourceText ?? undefined,
      skills: item.skills.length ? item.skills : undefined,
      linkStatus: 'OPEN',
    },
  });

  const match = rank(savedLead, candidateForRank(user.profile));
  const fallback = basicDraft(savedLead, user.profile?.fullName || user.name);
  const queued = await prisma.queueItem.upsert({
    select: leadSelect,
    where: { userId_jobLeadId: { userId, jobLeadId: savedLead.id } },
    create: { userId, jobLeadId: savedLead.id, ...match, status: 'QUEUED', ...fallback },
    update: match,
  });
  res.json({ id: savedLead.id, ...match, lead: { ...queued, jobLead: jobDetails(queued.jobLead) } });
}));
workspace.post('/leads', aiLimit, body, handle(async (req, res) => {
  const userId = res.locals.user.id;
  const { expectedUserId, ...capture } = req.body ?? {};
  if (expectedUserId !== undefined && expectedUserId !== userId) {
    throw new HttpError(409, 'Your signed-in account changed. Reload to review the post again.');
  }
  const input = captureSchema.parse(capture);
  if (shouldQueueAsyncExtraction(input)) {
    const task = await enqueueReelExtractionTask(userId, { url: input.url, text: input.text });
    res.status(202).json({ taskId: task.id, status: 'PROCESSING' });
    return;
  }
  res.json(await captureLead(userId, input));
}));
workspace.get('/tasks/:id', handle(async (req, res) => {
  const userId = res.locals.user.id;
  const id = String(req.params.id);
  const task = await prisma.ingestionTask.findFirst({
    where: { id, userId },
    select: { id: true, status: true, resultLeadId: true, errorMessage: true, updatedAt: true },
  });
  if (!task) throw new HttpError(404, 'Extraction task not found.');
  res.json(task);
}));
workspace.post('/leads/:id/reextract', aiLimit, express.json({ limit: '100kb' }), handle(async (req, res) => {
  const userId = res.locals.user.id;
  const jobLeadId = String(req.params.id);
  const { text: pastedText } = z.object({ text: z.string().trim().max(100000).optional() }).parse(req.body ?? {});
  const existing = await prisma.jobLead.findFirst({ where: { id: jobLeadId, ownerId: userId } });
  if (!existing) throw new HttpError(404, 'Saved lead not found.');

  const key = await userKey(userId).catch(() => '');
  const initialText = pastedText || existing.rawSourceText?.split('\n\nVerified listing: ')[0] || undefined;
  const expanded = await expandSourceContent(existing.sourceUrl ?? undefined, initialText);
  if (!expanded.sourceText?.trim() && !expanded.mediaParts.length && !existing.sourceUrl) {
    throw new HttpError(422, 'No caption or readable URL is stored for this lead.');
  }

  const sourceText = expanded.sourceText || existing.rawSourceText || null;
  const basic = fallbackLeadFromSource(sourceText ?? undefined, existing.sourceUrl ?? undefined);
  const parsed = (key ? await extractLeadFromContent({
    key, url: existing.sourceUrl ?? undefined, ...expanded,
  }).catch(() => null) : null) ?? {
    ...basic,
    company: ['Instagram Reel', 'Saved Lead', 'Forwarded Clip'].includes(basic.company) ||
      basic.company === existing.sourceUrl?.split('/')[2]?.replace(/^www\./, '') ? existing.company : basic.company,
    role: /^Saved Hiring /.test(basic.role) ? existing.role : basic.role,
    summary: existing.summary || basic.summary,
  };
  const nextCompany = parsed.company || existing.company;
  const nextRole = parsed.role || existing.role;
  const nextLocation = parsed.location || existing.location;
  const isBoardListing = ['GREENHOUSE', 'LEVER', 'ASHBY', 'HIMALAYAS', 'REMOTIVE'].includes(existing.sourceType);
  const cleanExistingApply =
    existing.applyUrl && !isSharedPostUrl(existing.applyUrl, isBoardListing ? null : existing.sourceUrl)
      ? existing.applyUrl
      : '';
  const enriched = await enrichSharedLead({
    company: nextCompany, role: nextRole, location: nextLocation,
    workMode: parsed.workMode !== 'UNKNOWN' ? parsed.workMode : existing.workMode,
    experienceLevel: parsed.experienceLevel !== 'UNKNOWN' ? parsed.experienceLevel : existing.experienceLevel,
    summary: parsed.summary || existing.summary || '',
    compensation: parsed.compensation || existing.compensation || '',
    experienceText: parsed.experienceText || existing.experienceText || '',
    eligibility: parsed.eligibility || existing.eligibility || '',
    deadline: parsed.deadline, recruiterEmail: parsed.recruiterEmail || existing.recruiterEmail || '',
    applyUrl: parsed.applyUrl || cleanExistingApply,
    skills: parsed.skills.length ? parsed.skills : existing.skills,
  }, existing.sourceUrl, sourceText, key);
  if (!enriched.applyUrl && !cleanExistingApply && /^Saved Hiring /.test(enriched.role)) {
    throw new HttpError(422, 'Could not identify the job. Please paste its caption or application link.');
  }
  if (excludedFromDiscovery(enriched)) throw new HttpError(422, catalogueMessage);
  const updatedLead = await prisma.jobLead.update({
    where: { id: existing.id },
    data: { ...enriched, deadline: enriched.deadline ?? existing.deadline, applyUrl: enriched.applyUrl || cleanExistingApply },
  });

  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { name: true, profile: true } });
  const match = rank(updatedLead, candidateForRank(user.profile));
  const fallback = basicDraft(updatedLead, user.profile?.fullName || user.name);
  const updatedQueue = await prisma.queueItem.upsert({
    where: { userId_jobLeadId: { userId, jobLeadId: updatedLead.id } },
    create: { userId, jobLeadId: updatedLead.id, ...match, ...fallback },
    update: match,
    select: leadSelect,
  });
  res.json({ ...reassess(updatedQueue, candidateForRank(user.profile), new Date()), jobLead: jobDetails(updatedQueue.jobLead) });
}));
workspace.patch('/leads/:id', express.json({ limit: '1kb' }), handle(async (req, res) => {
  const { status } = z.object({ status: z.enum(['PICKED','APPLIED','QUEUED','SNOOZED','SKIPPED']) }).parse(req.body);
  const result = await prisma.queueItem.updateMany({ where: {
    userId: res.locals.user.id, jobLeadId: String(req.params.id),
    jobLead: { linkStatus: { not: 'EXPIRED' }, OR: [{ deadline: null }, { deadline: { gt: new Date() } }] },
  }, data: {
    status, ...(status === 'QUEUED' ? { outcome: null } : {}), appliedAt: status === 'APPLIED' ? new Date() : null, snoozedUntil: status === 'SNOOZED' ? new Date(Date.now() + 86400000) : null,
  } });
  if (!result.count) throw new HttpError(404, 'Lead not found.');
  res.sendStatus(204);
}));
workspace.delete('/leads/:id', handle(async (req, res) => {
  const userId = res.locals.user.id;
  const jobLeadId = String(req.params.id);
  const deleted = await prisma.$transaction(async tx => {
    // Keep a dismissal for shared jobs so matching cannot immediately re-add them.
    const removedQueue = await tx.queueItem.updateMany({
      where: { userId, jobLeadId, jobLead: { ownerId: null } },
      data: { status: 'SKIPPED', historyHidden: true, snoozedUntil: null },
    });
    const removedOwned = await tx.jobLead.deleteMany({ where: { id: jobLeadId, ownerId: userId } });
    return removedQueue.count + removedOwned.count;
  });
  if (!deleted) throw new HttpError(404, 'Lead not found.');
  res.sendStatus(204);
}));
const referralLimit = rateLimit({
  windowMs: 60_000,
  limit: 20,
  keyGenerator: (_req, res) => res.locals.user.id,
  message: { error: 'Please wait a minute before searching for more referral contacts.' },
});
workspace.post('/referrals/search', referralLimit, express.json({ limit: '8kb' }), handle(async (req, res) => {
  const userId = res.locals.user.id;
  const input = z.object({
    company: z.string().trim().min(1).max(120),
    role: z.string().trim().min(1).max(160),
    location: z.string().trim().max(120).optional(),
    college: z.string().trim().max(120).optional(),
    refresh: z.boolean().optional(),
  }).strict().parse(req.body);

  const [geminiKey, user] = await Promise.all([
    userKey(userId).catch(() => undefined),
    prisma.user.findUnique({
      where: { id: userId },
      select: {
        name: true,
        careerPlan: { select: { college: true } },
        profile: { select: { fullName: true, experienceLevel: true, yearsOfExperience: true, skills: true, parsedJson: true } },
      },
    }),
  ]);
  const rawProjects = user?.profile?.parsedJson && typeof user.profile.parsedJson === 'object'
    ? (user.profile.parsedJson as { projects?: unknown }).projects
    : undefined;
  const projects = Array.isArray(rawProjects)
    ? rawProjects.filter((p): p is string => typeof p === 'string').slice(0, 5)
    : [];

  res.json(await findReferralContacts({
    company: input.company,
    role: input.role,
    location: input.location,
    college: input.college || user?.careerPlan?.college,
    refresh: input.refresh,
    geminiKey,
    candidate: user ? {
      fullName: user.profile?.fullName || user.name,
      experienceLevel: user.profile?.experienceLevel,
      yearsOfExperience: user.profile?.yearsOfExperience,
      skills: user.profile?.skills || [],
      projects,
    } : undefined,
  }));
}));
