import { z } from 'zod';
import type { CandidateProfile, JobLead } from '@prisma/client';
import { prisma } from './prisma.js';
import { decryptSecret } from './crypto.js';
import { extract } from './gemini.js';
import { callLightweightFallback } from './lightweightLlm.js';
import { env } from '../config/env.js';
import { classifyJobRegion, isExplicitForeignLocationQuery, selectIndiaPreferredMix } from './indiaPreference.js';
import { curatedLimit, minimumMatch } from './morningQueue.js';
import { jobMatchEvidence } from './aiMatching.js';
import { rank } from './matching.js';
export { rank } from './matching.js';

export const draftSchema = z.object({
  coldEmailSubject: z.string().trim().min(1).max(200),
  coldEmailBody: z.string().trim().min(1).max(3000),
  referralDmBody: z.string().trim().min(1).max(1500),
}).strict();

export function basicDraft(job: Pick<JobLead, 'role' | 'company'>, name: string) {
  return {
    coldEmailSubject: 'Interest in the ' + job.role + ' role',
    coldEmailBody: 'Hello ' + job.company + ' team,\n\nI’m interested in your ' + job.role + ' opening. Could we discuss the role and the experience you are looking for?\n\nThank you,\n' + name,
    referralDmBody: 'Hi! I’m interested in the ' + job.role + ' position at ' + job.company + '. Would you be open to discussing the team or a referral? Thanks, ' + name,
  };
}

export function candidateForRank(profile: CandidateProfile | null) {
  if (!profile) return null;
  const parsed = profile.parsedJson as { projects?: string[] } | null;
  return {
    skills: profile.skills,
    targetRoles: profile.targetRoles,
    experienceLevel: profile.experienceLevel,
    yearsOfExperience: profile.yearsOfExperience,
    workModes: profile.workModes,
    allowStretch: profile.allowStretch,
    allowAdjacentRoles: profile.allowAdjacentRoles,
    onsiteCities: profile.onsiteCities,
    location: profile.location,
    rawResumeText: profile.rawResumeText,
    projects: Array.isArray(parsed?.projects) ? parsed.projects : [],
  };
}

export function resolveKey(geminiApiKeyEnc: string | null | undefined) {
  const serverKey = env.GEMINI_API_KEY.trim();
  if (geminiApiKeyEnc) {
    try {
      return decryptSecret(geminiApiKeyEnc);
    } catch {
      return serverKey;
    }
  }
  return serverKey;
}

type DraftProfile =
  | (Partial<Pick<
      CandidateProfile,
      | 'fullName'
      | 'experienceLevel'
      | 'yearsOfExperience'
      | 'location'
      | 'linkedinUrl'
      | 'githubUrl'
      | 'portfolioUrl'
      | 'skills'
      | 'targetRoles'
      | 'rawResumeText'
      | 'parsedJson'
    >>)
  | null;
type DraftJob = Partial<
  Pick<JobLead, 'company' | 'role' | 'location' | 'workMode' | 'experienceLevel' | 'skills' | 'summary' | 'rawSourceText'>
> &
  Pick<JobLead, 'company' | 'role' | 'skills' | 'rawSourceText'>;

const OUTREACH_SYSTEM_PROMPT = [
  'You write high-converting, concise, human-sounding cold application emails and referral DMs for software/tech roles.',
  'Return strictly valid JSON with keys: coldEmailSubject, coldEmailBody, referralDmBody.',
  'Rules:',
  '- coldEmailSubject: specific and professional (<= 90 chars), referencing the exact role and 1-2 core strengths (e.g. "Full Stack Engineer Application — TypeScript & React (3+ yrs)"). Avoid generic phrases like "Interest in the ... role".',
  '- coldEmailBody: 110-175 words, first-person, tailored specifically to the job description/company and grounded strictly in facts from the candidate profile/resume.',
  '  Structure: (1) Direct, specific opening tying your background to what the role/team is building; (2) 2-3 concrete proof points using the candidate\'s overlapping skills, experience, and real projects/achievements; (3) Clear call to action noting attached resume and portfolio/GitHub/LinkedIn links if provided; (4) Professional sign-off with the candidate\'s name.',
  '- referralDmBody: 55-90 words tailored for a LinkedIn DM asking an employee/manager for a referral, citing 1-2 relevant skills or project highlights.',
  '- NEVER invent companies, metrics, degrees, or skills not present in the supplied JSON.',
].join('\n');

function extractProjectsFromProfile(profile: DraftProfile): string[] {
  const parsed = profile?.parsedJson as { projects?: unknown } | null | undefined;
  return Array.isArray(parsed?.projects)
    ? parsed.projects.filter((p): p is string => typeof p === 'string' && p.trim().length > 0).slice(0, 4)
    : [];
}

/** Builds a tailored deterministic outreach draft grounded in overlapping skills and profile facts when LLMs are unavailable. */
export function smartFallbackDraft(job: DraftJob, name: string, profile?: DraftProfile) {
  const cleanName = profile?.fullName?.trim() || name.trim() || 'Candidate';
  const jobSkills = (job.skills || []).map(s => s.trim()).filter(Boolean);
  const candSkills = (profile?.skills || []).map(s => s.trim()).filter(Boolean);
  const candLower = new Set(candSkills.map(s => s.toLowerCase()));
  const matched = jobSkills.filter(s => candLower.has(s.toLowerCase()));
  const highlighted = (matched.length ? matched : candSkills.length ? candSkills : jobSkills).slice(0, 4);
  const expPart =
    typeof profile?.yearsOfExperience === 'number' && profile.yearsOfExperience > 0
      ? `${profile.yearsOfExperience}+ years of hands-on experience`
      : profile?.experienceLevel && profile.experienceLevel !== 'UNKNOWN'
        ? `${profile.experienceLevel.toLowerCase()} background`
        : 'hands-on engineering experience';
  const skillPhrase = highlighted.length ? highlighted.join(', ') : 'modern software engineering';
  const projects = extractProjectsFromProfile(profile ?? null);
  const projectLine = projects[0] ? `\n\nMost recently, I worked on ${projects[0].replace(/\.+$/, '')}.` : '';
  const links = [profile?.githubUrl, profile?.linkedinUrl, profile?.portfolioUrl].filter(Boolean);
  const linksLine = links.length ? `\nLinks: ${links.join(' · ')}` : '';

  const coldEmailSubject = `${job.role} Application — ${cleanName}${highlighted.length ? ` (${highlighted.slice(0, 2).join(' & ')})` : ''}`.slice(0, 120);
  const coldEmailBody = [
    `Hi ${job.company} Hiring Team,`,
    '',
    `I'm applying for the ${job.role} role at ${job.company}. With ${expPart} working with ${skillPhrase}, I'd love to contribute to your engineering team.${projectLine}`,
    '',
    `I've attached my resume with further details on my work and outcomes.${linksLine}`,
    '',
    `Would you have a few minutes this week to connect if my background aligns with what you're looking for?`,
    '',
    'Best regards,',
    cleanName,
  ].join('\n');

  const referralDmBody = `Hi! I'm ${cleanName} (${expPart} in ${skillPhrase}) and I'm very interested in the ${job.role} opening at ${job.company}. Would you be open to sharing any advice or referring me if my profile looks like a fit? Happy to share my resume. Thanks!`;

  return { coldEmailSubject, coldEmailBody, referralDmBody };
}

export async function generateOutreachDraftWithMeta(params: {
  geminiKey?: string;
  candidateName: string;
  profile: DraftProfile;
  job: DraftJob;
  deps?: {
    runGemini?: typeof extract<z.infer<typeof draftSchema>>;
    runFallback?: typeof callLightweightFallback<z.infer<typeof draftSchema>>;
  };
}): Promise<{
  coldEmailSubject: string;
  coldEmailBody: string;
  referralDmBody: string;
  provider: 'gemini' | 'groq' | 'openrouter' | 'pollinations' | 'custom' | 'profile';
  modelUsed: string;
}> {
  const { geminiKey, candidateName, profile, job, deps } = params;
  const projects = extractProjectsFromProfile(profile);
  const payload = JSON.stringify({
    candidate: {
      name: profile?.fullName || candidateName,
      experienceLevel: profile?.experienceLevel || 'UNKNOWN',
      yearsOfExperience: profile?.yearsOfExperience ?? null,
      location: profile?.location || '',
      skills: (profile?.skills || []).slice(0, 20),
      targetRoles: (profile?.targetRoles || []).slice(0, 8),
      projects,
      links: {
        github: profile?.githubUrl || '',
        linkedin: profile?.linkedinUrl || '',
        portfolio: profile?.portfolioUrl || '',
      },
      resumeHighlights: (profile?.rawResumeText || '').slice(0, 1400),
    },
    job: {
      company: job.company,
      role: job.role,
      location: job.location || '',
      workMode: job.workMode || 'UNKNOWN',
      experienceLevel: job.experienceLevel || 'UNKNOWN',
      skills: (job.skills || []).slice(0, 15),
      summary: job.summary || '',
      description: (job.rawSourceText || '').slice(0, 1800),
    },
  });

  if (geminiKey?.trim()) {
    try {
      const runGemini = deps?.runGemini ?? extract;
      const result = await runGemini(geminiKey.trim(), OUTREACH_SYSTEM_PROMPT, [{ text: payload }], draftSchema);
      return { ...result, provider: 'gemini', modelUsed: env.GEMINI_MODEL };
    } catch (err) {
      console.warn('[outreach:gemini-failed]', err instanceof Error ? err.message : 'failed');
    }
  }

  try {
    const runFallback = deps?.runFallback ?? callLightweightFallback;
    const result = await runFallback({
      systemPrompt: OUTREACH_SYSTEM_PROMPT,
      userPrompt: payload,
      schema: draftSchema,
    });
    return { ...result.data, provider: result.provider, modelUsed: result.modelUsed };
  } catch (err) {
    console.warn('[outreach:fallback-failed]', err instanceof Error ? err.message : 'failed');
  }

  const fallback = smartFallbackDraft(job, candidateName, profile);
  return { ...fallback, provider: 'profile', modelUsed: 'profile-template' };
}

export async function generateOutreachDraft(key: string, candidateName: string, profile: DraftProfile, job: DraftJob) {
  const { coldEmailSubject, coldEmailBody, referralDmBody } = await generateOutreachDraftWithMeta({
    geminiKey: key,
    candidateName,
    profile,
    job,
  });
  return { coldEmailSubject, coldEmailBody, referralDmBody };
}

const leadsSyncLimit = 25;
async function findPgVectorGlobalShortlist(
  userId: string,
  indiaOnly: boolean,
): Promise<Map<string, number> | null> {
  try {
    const profileVecRows = await prisma.$queryRaw<Array<{ vec: string | null }>>`
      SELECT embedding::text AS vec
      FROM "CandidateProfile"
      WHERE "userId" = ${userId} AND embedding IS NOT NULL
      LIMIT 1
    `;
    const vec = profileVecRows[0]?.vec;
    if (!vec) return null;

    const rows = await prisma.$queryRaw<Array<{ id: string; vector_score: number }>>`
      SELECT
        j.id,
        (1 - (j.embedding <=> ${vec}::vector)) AS vector_score
      FROM "JobLead" j
      WHERE j."ownerId" IS NULL
        AND NOT j."discoveryExcluded"
        AND j."linkStatus" = 'OPEN'::"LinkStatus"
        AND j.embedding IS NOT NULL
        AND (${indiaOnly}::boolean = false OR j."isIndiaEligible" = true)
        AND (j."postedAt" IS NULL OR j."postedAt" >= NOW() - INTERVAL '30 days')
      ORDER BY j.embedding <=> ${vec}::vector ASC
      LIMIT 100
    `;
    if (!rows.length) return null;
    return new Map(rows.map(r => [r.id, Number(r.vector_score) || 0]));
  } catch (err) {
    console.warn('[queue:pgvector]', err instanceof Error ? err.message : 'fallback to deterministic ranking');
    return null;
  }
}

export async function syncUserQueue(userId: string, options: { skipAi?: boolean } = {}) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, name: true, profile: true, geminiApiKeyEnc: true },
  });
  if (!user) return;
  const existing = await prisma.queueItem.findMany({ where: { userId }, include: { jobLead: true } });
  const byLead = new Map(existing.map(i => [i.jobLeadId, i]));
  const rankProfile = candidateForRank(user.profile);
  const foreignRequested = user.profile?.location
    ? isExplicitForeignLocationQuery([user.profile.location.toLowerCase()])
    : false;

  const vectorShortlist = user.profile
    ? await findPgVectorGlobalShortlist(userId, !foreignRequested)
    : null;

  const openWhere = { ownerId: null, discoveryExcluded: false, linkStatus: 'OPEN' as const,
    OR: [{ deadline: null }, { deadline: { gt: new Date() } }] };

  const staleForeignIds = foreignRequested
    ? []
    : existing
        .filter(item => item.jobLead.ownerId === null && item.status === 'QUEUED' && classifyJobRegion(item.jobLead) === 'FOREIGN')
        .map(item => item.id);
  const staleForeignSet = new Set(staleForeignIds);

  const scoredExisting = existing
    .filter(item => !staleForeignSet.has(item.id) && (item.jobLead.ownerId === userId || item.status === 'QUEUED'))
    .map(item => ({ item, job: item.jobLead, ...rank(item.jobLead, rankProfile) }));

  type RankedJob = { job: JobLead; matchScore: number; matchReason: string };
  const groups = new Map<string, RankedJob[]>();
  let cursor: string | undefined;
  do {
    const batch: JobLead[] = await prisma.jobLead.findMany({
      where: openWhere, orderBy: [{ scrapedAt: 'desc' }, { id: 'asc' }], take: 400,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    for (const job of batch) {
      if (byLead.has(job.id)) continue;
      const region = classifyJobRegion(job);
      if (!foreignRequested && region === 'FOREIGN') continue;
      const fit = rank(job, rankProfile);
      if (fit.matchScore < minimumMatch) continue;
      const group = groups.get(region) || [];
      group.push({ job, ...fit });
      groups.set(region, group);
    }
    for (const group of groups.values()) {
      group.sort((a, b) => b.matchScore - a.matchScore ||
        (vectorShortlist?.get(b.job.id) ?? 0) - (vectorShortlist?.get(a.job.id) ?? 0));
      group.splice(leadsSyncLimit);
    }
    cursor = batch.length === 400 ? batch[batch.length - 1].id : undefined;
  } while (cursor);
  const scoredNewGlobal = [...groups.values()].flat().sort((a, b) => b.matchScore - a.matchScore);

  const key = options.skipAi ? '' : resolveKey(user.geminiApiKeyEnc);
  if (key && user.profile) {
    const top = [...scoredExisting, ...scoredNewGlobal].filter(entry => entry.matchScore >= minimumMatch)
      .sort((a, b) => b.matchScore - a.matchScore).slice(0, 12);
    const evidence = await jobMatchEvidence(key, user.profile, top.map(entry => entry.job));
    for (const entry of top) {
      const detail = evidence.get(entry.job.id);
      if (detail) entry.matchReason += '\n' + detail;
    }
  }

  const updates: Promise<unknown>[] = staleForeignIds.length
    ? [prisma.queueItem.deleteMany({ where: { id: { in: staleForeignIds }, status: 'QUEUED' } })]
    : [];
  for (const entry of scoredExisting) {
    const refined = { matchScore: entry.matchScore, matchReason: entry.matchReason };
    if (entry.item.matchScore !== refined.matchScore || entry.item.matchReason !== refined.matchReason) {
      updates.push(prisma.queueItem.update({ where: { id: entry.item.id }, data: refined }));
    }
  }

  const name = user.profile?.fullName || user.name;
  const matchedNewGlobal = scoredNewGlobal
    .filter(entry => entry.matchScore >= minimumMatch);
  const eligibleNewGlobal = foreignRequested
    ? matchedNewGlobal.slice(0, leadsSyncLimit)
    : selectIndiaPreferredMix(
        matchedNewGlobal.filter(entry => classifyJobRegion(entry.job) !== 'FOREIGN'),
        entry => classifyJobRegion(entry.job),
        { limit: leadsSyncLimit, targetIndiaRatio: env.INDIA_PREFERENCE_RATIO, allowGlobalFallbackWhenEmpty: true },
      );

  for (const { job, ...match } of eligibleNewGlobal) {
    updates.push(
      prisma.queueItem.upsert({
        where: { userId_jobLeadId: { userId, jobLeadId: job.id } },
        create: { userId, jobLeadId: job.id, ...match, ...basicDraft(job, name) },
        update: match,
      }),
    );
  }
  await Promise.all(updates);
}

export async function prepareQueues() {
  const users = await prisma.user.findMany({ select: { id: true, name: true, profile: true, geminiApiKeyEnc: true } });
  let failures = 0;
  for (const user of users) {
    await syncUserQueue(user.id);
    const key = resolveKey(user.geminiApiKeyEnc);
    if (!key) continue;
    const queued = await prisma.queueItem.findMany({
      where: { userId: user.id, status: 'QUEUED', matchScore: { gte: minimumMatch }, jobLead: { linkStatus: { not: 'EXPIRED' } } },
      include: { jobLead: true }, orderBy: { matchScore: 'desc' },
    });
    let aiDraftsUsed = 0;
    for (const item of queued) {
      const job = item.jobLead;
      if (!job.ownerId && aiDraftsUsed >= curatedLimit) continue;
      const fallback = basicDraft(job, user.profile?.fullName || user.name);
      if (item.coldEmailBody && item.coldEmailBody !== fallback.coldEmailBody) continue;
      if (!job.ownerId) aiDraftsUsed++;
      try {
        const draft = await generateOutreachDraft(key, user.name, user.profile, job);
        await prisma.queueItem.updateMany({ where: { id: item.id, status: 'QUEUED' }, data: draft });
      } catch { failures++; }
    }
  }
  return failures;
}

export async function wakeSnoozed(userId?: string) {
  await prisma.queueItem.updateMany({ where: { userId, status: 'SNOOZED', snoozedUntil: { lte: new Date() } }, data: { status: 'QUEUED', snoozedUntil: null } });
}
