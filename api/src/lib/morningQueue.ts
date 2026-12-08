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
          { ownerId: null, linkStatus: 'OPEN' },
          { ownerId: userId, linkStatus: { not: 'EXPIRED' } },
        ] },
      ],
    },
    OR: [
      { matchScore: { gte: minimumMatch } },
      { jobLead: { ownerId: userId } },
    ],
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
