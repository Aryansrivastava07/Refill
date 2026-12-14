import { rank } from './matching.js';
import { excludedFromDiscovery } from './cataloguePolicy.js';
export const minimumMatch = 50;
export const curatedLimit = 6;
export function eligibleQueueItems(userId, now) {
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
export const queueOrder = [
    { matchScore: 'desc' }, { createdAt: 'desc' }, { id: 'asc' },
];
export function morningSelection(ranked) {
    let curated = 0;
    return ranked.filter(item => {
        if (item.jobLead.ownerId !== null)
            return true;
        curated++;
        return curated <= curatedLimit;
    });
}
// Recheck persisted scores before selecting or sending a recommendation.
export function currentRecommendations(rows, profile) {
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
