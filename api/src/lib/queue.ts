import { z } from 'zod';
import type { CandidateProfile, JobLead } from '@prisma/client';
import { prisma } from './prisma.js';
import { decryptSecret } from './crypto.js';
import { extract } from './gemini.js';
import { env } from '../config/env.js';
import { aiRankJobs, type AiJob } from './aiMatching.js';
import { classifyJobRegion, isExplicitForeignLocationQuery, selectIndiaPreferredMix } from './indiaPreference.js';
import { curatedLimit, minimumMatch } from './morningQueue.js';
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

type DraftProfile = Pick<CandidateProfile, 'fullName' | 'skills' | 'targetRoles'> | null;
type DraftJob = Pick<JobLead, 'company' | 'role' | 'skills' | 'rawSourceText'>;

export async function generateOutreachDraft(key: string, candidateName: string, profile: DraftProfile, job: DraftJob) {
  return extract(
    key,
    'Write a short first-person cold email and referral DM for this candidate and job. Use only supplied facts.',
    [{
      text: JSON.stringify({
        candidate: { name: profile?.fullName || candidateName, skills: profile?.skills || [], targetRoles: profile?.targetRoles || [] },
        job: { company: job.company, role: job.role, skills: job.skills, description: job.rawSourceText?.slice(0, 2000) || '' },
      }),
    }],
    draftSchema,
  );
}

const leadsSyncLimit = 25;
const aiShortlistThreshold = 35;
const aiBatchLimit = 15;

async function findPgVectorGlobalShortlist(
  userId: string,
  indiaOnly: boolean,
  yearsOfExperience: number | null | undefined,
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

    const years = typeof yearsOfExperience === 'number' && Number.isFinite(yearsOfExperience) ? yearsOfExperience : null;
    const rows = await prisma.$queryRaw<Array<{ id: string; vector_score: number }>>`
      SELECT
        j.id,
        (1 - (j.embedding <=> ${vec}::vector)) AS vector_score
      FROM "JobLead" j
      WHERE j."ownerId" IS NULL
        AND j."linkStatus" = 'OPEN'::"LinkStatus"
        AND j.embedding IS NOT NULL
        AND (${indiaOnly}::boolean = false OR j."isIndiaEligible" = true)
        AND (${years}::double precision IS NULL OR j."minYearsExp" IS NULL OR j."minYearsExp" <= (${years}::double precision + 1.0))
        AND (${years}::double precision IS NULL OR j."maxYearsExp" IS NULL OR j."maxYearsExp" >= GREATEST(0.0, ${years}::double precision - 2.0))
        AND (j."postedAt" IS NULL OR j."postedAt" >= NOW() - INTERVAL '30 days')
      ORDER BY j.embedding <=> ${vec}::vector ASC
      LIMIT 20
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
    ? await findPgVectorGlobalShortlist(userId, !foreignRequested, user.profile.yearsOfExperience)
    : null;

  const global = vectorShortlist
    ? await prisma.jobLead.findMany({ where: { id: { in: [...vectorShortlist.keys()] }, ownerId: null, linkStatus: 'OPEN' } })
    : await prisma.jobLead.findMany({ where: { ownerId: null, linkStatus: 'OPEN' }, orderBy: { scrapedAt: 'desc' }, take: 400 });

  const staleForeignIds = foreignRequested
    ? []
    : existing
        .filter(item => item.jobLead.ownerId === null && item.status === 'QUEUED' && classifyJobRegion(item.jobLead) === 'FOREIGN')
        .map(item => item.id);
  const staleForeignSet = new Set(staleForeignIds);

  // 1. Score existing modifiable items and new global items (ordered by pgvector similarity when available)
  const scoredExisting = existing
    .filter(item => !staleForeignSet.has(item.id) && (item.jobLead.ownerId === userId || item.status === 'QUEUED'))
    .map(item => ({ item, job: item.jobLead, ...rank(item.jobLead, rankProfile) }));

  const scoredNewGlobal = global
    .filter(j => !byLead.has(j.id) && (foreignRequested || classifyJobRegion(j) !== 'FOREIGN'))
    .map(job => {
      const base = rank(job, rankProfile);
      const vecSim = vectorShortlist?.get(job.id);
      if (vecSim !== undefined) {
        return { job, matchScore: Math.max(base.matchScore, Math.round(vecSim * 100)), matchReason: base.matchReason };
      }
      return { job, ...base };
    })
    .sort((a, b) => b.matchScore - a.matchScore);

  // 2. Pass top 12-15 hybrid-matched jobs + owned leads into Stage-2 aiRankJobs
  const key = options.skipAi ? '' : resolveKey(user.geminiApiKeyEnc);
  const shortlistPool: AiJob[] = [
    ...scoredExisting.filter(s => s.job.ownerId === userId || s.matchScore >= aiShortlistThreshold).map(s => s.job),
    ...scoredNewGlobal
      .filter(s => vectorShortlist !== null || s.matchScore >= aiShortlistThreshold)
      .slice(0, 15)
      .map(s => s.job),
  ].slice(0, aiBatchLimit);
  const aiScores = key && user.profile ? await aiRankJobs(key, user.profile, shortlistPool) : new Map();

  const updates: Promise<unknown>[] = staleForeignIds.length
    ? [prisma.queueItem.deleteMany({ where: { id: { in: staleForeignIds } } })]
    : [];
  for (const entry of scoredExisting) {
    const refined = aiScores.get(entry.job.id) ?? { matchScore: entry.matchScore, matchReason: entry.matchReason };
    if (entry.item.matchScore !== refined.matchScore || entry.item.matchReason !== refined.matchReason) {
      updates.push(prisma.queueItem.update({ where: { id: entry.item.id }, data: refined }));
    }
  }

  const name = user.profile?.fullName || user.name;
  const matchedNewGlobal = scoredNewGlobal
    .map(entry => ({ job: entry.job, ...(aiScores.get(entry.job.id) ?? { matchScore: entry.matchScore, matchReason: entry.matchReason }) }))
    .filter(entry => entry.matchScore >= minimumMatch)
    .sort((a, b) => b.matchScore - a.matchScore);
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
  let fallbackGlobalCache: Awaited<ReturnType<typeof prisma.jobLead.findMany>> | null = null;
  let failures = 0;

  for (const user of users) {
    const existing = await prisma.queueItem.findMany({ where: { userId: user.id }, include: { jobLead: true } });
    const byLead = new Map(existing.map(i => [i.jobLeadId, i]));
    const rankProfile = candidateForRank(user.profile);
    const key = resolveKey(user.geminiApiKeyEnc);
    const foreignRequested = user.profile?.location
      ? isExplicitForeignLocationQuery([user.profile.location.toLowerCase()])
      : false;

    const vectorShortlist = user.profile
      ? await findPgVectorGlobalShortlist(user.id, !foreignRequested, user.profile.yearsOfExperience)
      : null;

    const global = vectorShortlist
      ? await prisma.jobLead.findMany({ where: { id: { in: [...vectorShortlist.keys()] }, ownerId: null, linkStatus: 'OPEN' } })
      : (fallbackGlobalCache ??= await prisma.jobLead.findMany({ where: { ownerId: null, linkStatus: 'OPEN' }, orderBy: { scrapedAt: 'desc' }, take: 400 }));

    const rankedGlobal = global
      .filter(j => !byLead.has(j.id) || byLead.get(j.id)?.status === 'QUEUED')
      .map(job => {
        const base = rank(job, rankProfile);
        const vecSim = vectorShortlist?.get(job.id);
        return vecSim !== undefined
          ? { job, matchScore: Math.max(base.matchScore, Math.round(vecSim * 100)), matchReason: base.matchReason }
          : { job, ...base };
      })
      .sort((a, b) => b.matchScore - a.matchScore);

    const ownedQueued = existing
      .filter(({ jobLead: job, status }) => job.ownerId === user.id && status === 'QUEUED' && job.linkStatus !== 'EXPIRED')
      .map(({ jobLead: job }) => ({ job, ...rank(job, rankProfile) }));

    const shortlistPool: AiJob[] = [
      ...ownedQueued.map(s => s.job),
      ...rankedGlobal
        .filter(s => vectorShortlist !== null || s.matchScore >= aiShortlistThreshold)
        .slice(0, 15)
        .map(s => s.job),
    ].slice(0, aiBatchLimit);
    const aiScores = key && user.profile ? await aiRankJobs(key, user.profile, shortlistPool) : new Map();

    const refinedGlobal = rankedGlobal
      .map(entry => ({ job: entry.job, ...(aiScores.get(entry.job.id) ?? { matchScore: entry.matchScore, matchReason: entry.matchReason }) }))
      .sort((a, b) => b.matchScore - a.matchScore);
    const rawMatching = refinedGlobal.filter(item => item.matchScore >= minimumMatch);
    const matching = foreignRequested
      ? rawMatching.slice(0, leadsSyncLimit)
      : selectIndiaPreferredMix(
          rawMatching.filter(item => classifyJobRegion(item.job) !== 'FOREIGN'),
          item => classifyJobRegion(item.job),
          { limit: leadsSyncLimit, targetIndiaRatio: env.INDIA_PREFERENCE_RATIO, allowGlobalFallbackWhenEmpty: true },
        );
    const matchingIds = new Set(matching.map(item => item.job.id));

    for (const { job, ...match } of refinedGlobal) {
      if (matchingIds.has(job.id)) continue;
      const saved = byLead.get(job.id);
      if (saved && (saved.matchScore !== match.matchScore || saved.matchReason !== match.matchReason)) {
        await prisma.queueItem.updateMany({ where: { id: saved.id, status: 'QUEUED' }, data: match });
      }
    }

    const candidates = [
      ...matching,
      ...ownedQueued.map(entry => ({ job: entry.job, ...(aiScores.get(entry.job.id) ?? { matchScore: entry.matchScore, matchReason: entry.matchReason }) })),
    ];

    let aiDraftsUsed = 0;
    for (const { job, ...match } of candidates) {
      const existingItem = byLead.get(job.id);
      const fallback = basicDraft(job, user.profile?.fullName || user.name);
      let draft = existingItem?.coldEmailBody ? undefined : fallback;
      const shouldAiDraft =
        match.matchScore >= minimumMatch &&
        key &&
        (job.ownerId === user.id || aiDraftsUsed < curatedLimit) &&
        (!existingItem?.coldEmailBody || existingItem.coldEmailBody === fallback.coldEmailBody);
      if (shouldAiDraft) {
        if (job.ownerId === null) aiDraftsUsed++;
        try {
          draft = await generateOutreachDraft(key, user.name, user.profile, job);
        } catch { failures++; }
      }
      await prisma.queueItem.upsert({
        where: { userId_jobLeadId: { userId: user.id, jobLeadId: job.id } },
        create: { userId: user.id, jobLeadId: job.id, ...match, ...(draft || fallback) },
        update: { ...match, ...draft },
      });
    }
  }
  return failures;
}

export async function wakeSnoozed(userId?: string) {
  await prisma.queueItem.updateMany({ where: { userId, status: 'SNOOZED', snoozedUntil: { lte: new Date() } }, data: { status: 'QUEUED', snoozedUntil: null } });
}
