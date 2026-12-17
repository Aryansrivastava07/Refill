import { evaluateMatch } from './matching.js';
import { excludedFromDiscovery } from './cataloguePolicy.js';
import { classifyJobRegion, isExplicitForeignLocationQuery, selectIndiaPreferredMix } from './indiaPreference.js';
import { env } from '../config/env.js';
import type { Prisma } from '@prisma/client';

export const minimumMatch = 50;
export const curatedLimit = 6;

export function eligibleQueueItems(userId: string, now: Date): Prisma.QueueItemWhereInput {
  return {
    userId,
    status: 'QUEUED',
    emailDispatch: null,
    jobLead: {
      AND: [
        { OR: [{ deadline: null }, { deadline: { gt: now } }] },
        { OR: [
          { ownerId: null, linkStatus: 'OPEN', discoveryExcluded: false },
          { ownerId: userId, linkStatus: { not: 'EXPIRED' } },
        ] },
      ],
    },
  };
}

export const queueOrder: Prisma.QueueItemOrderByWithRelationInput[] = [
  { matchScore: 'desc' }, { createdAt: 'desc' }, { id: 'asc' },
];

export function morningSelection<T extends { jobLead: { ownerId: string | null } }>(ranked: T[]): T[] {
  let curated = 0;
  return ranked.filter(item => {
    if (item.jobLead.ownerId !== null) return true;
    curated++;
    return curated <= curatedLimit;
  });
}

type Profile = Parameters<typeof evaluateMatch>[1];
type Listing = Parameters<typeof evaluateMatch>[0] & {
  ownerId: string | null; deadline?: Date | null; linkStatus?: string; discoveryExcluded?: boolean;
};
type Row = { jobLead: Listing; matchScore: number; matchReason?: string | null };

export function availableForMatching(job: Listing, now: Date) {
  if (job.linkStatus === 'EXPIRED' || (job.deadline && job.deadline <= now)) return false;
  return job.ownerId !== null || (job.linkStatus === 'OPEN' && !job.discoveryExcluded && !excludedFromDiscovery(job.role));
}

export function reassess<T extends Row>(row: T, profile: Profile, now: Date) {
  const match = evaluateMatch(row.jobLead, profile, now);
  // Retain AI notes only while the underlying deterministic breakdown is still current.
  if (match.decision === 'eligible' && row.matchScore === match.matchScore &&
      row.matchReason?.startsWith(match.matchReason + '\n')) {
    match.matchReason = row.matchReason;
  }
  return { ...row, ...match };
}

// Apply the same regional selection to all recommendation channels, retaining score order.
export function regionalSelection<T extends { job: Listing }>(items: T[], profile: Profile, limit?: number) {
  if (isExplicitForeignLocationQuery([profile?.location || ''])) return items.slice(0, limit);
  const selected = new Set(selectIndiaPreferredMix(
    items.filter(entry => entry.job.ownerId === null), entry => classifyJobRegion(entry.job),
    { limit, targetIndiaRatio: env.INDIA_PREFERENCE_RATIO },
  ));
  return items.filter(entry => entry.job.ownerId !== null || selected.has(entry));
}

export function currentRecommendations<T extends Row>(rows: T[], profile: Profile, now = new Date()) {
  const ranked = rows.filter(row => availableForMatching(row.jobLead, now))
    .map(row => reassess(row, profile, now))
    .filter(row => row.decision === 'eligible' && row.matchScore >= minimumMatch)
    .sort((a, b) => b.matchScore - a.matchScore);
  return regionalSelection(ranked.map(row => ({ job: row.jobLead, row })), profile).map(entry => entry.row);
}
