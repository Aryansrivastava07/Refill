import { rank } from './matching.js';
import { excludedFromDiscovery } from './cataloguePolicy.js';
import type { Prisma } from '@prisma/client';

export const minimumMatch = 50;
export const curatedLimit = 6;

export function eligibleQueueItems(userId: string, now: Date): Prisma.QueueItemWhereInput {
  return {
    userId,
    status: 'QUEUED',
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

// Recheck persisted scores before selecting or sending a recommendation.
export function currentRecommendations<T extends { jobLead: Parameters<typeof rank>[0] & { ownerId: string | null }; matchScore: number; matchReason?: string | null }>(
  rows: T[], profile: Parameters<typeof rank>[1],
) {
  return rows.filter(row => row.jobLead.ownerId !== null || !excludedFromDiscovery(row.jobLead.role)).map(row => {
    const match = rank(row.jobLead, profile);
    if (row.matchScore === match.matchScore && row.matchReason?.startsWith(match.matchReason + '\n')) {
      match.matchReason = row.matchReason;
    }
    return { ...row, ...match };
  })
    .filter(row => row.jobLead.ownerId !== null || row.matchScore >= minimumMatch)
    .sort((a, b) => b.matchScore - a.matchScore);
}
