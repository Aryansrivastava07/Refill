import { prisma } from './prisma.js';
import { basicDraft, candidateForRank } from './queue.js';
import { evaluateMatch } from './matching.js';
import { availableForMatching, minimumMatch } from './morningQueue.js';
import { opportunityKeys } from './opportunities.js';

// Add new matches without moving existing applications, skips or snoozes back to the queue.
export async function syncFreshJobs(userId: string, since: Date, now: Date, missingOnly = false) {
  const profile = await prisma.candidateProfile.findUnique({ where: { userId } });
  const plan = await prisma.careerPlan.findUnique({ where: { userId }, select: { companies: true } });
  const watching = new Set(plan?.companies.map(c => c.toLowerCase()) || []);
  if (!profile && !watching.size) return 0;
  const candidate = candidateForRank(profile);
  const existing = await prisma.queueItem.findMany({
    where: { userId },
    select: { jobLeadId: true, status: true, historyHidden: true, jobLead: { select: {
      id: true, company: true, role: true, sourceType: true, location: true, applyUrl: true,
    } } },
  });
  const byId = new Map(existing.map(row => [row.jobLeadId, row]));
  const seen = new Set(existing.filter(row => row.status !== 'QUEUED' || row.historyHidden)
    .flatMap(row => opportunityKeys(row.jobLead).filter(key => key.startsWith('link:'))));
  let count = 0;
  let after: string | undefined;
  for (;;) {
    const jobs = await prisma.jobLead.findMany({
      where: {
        OR: [
          { ownerId: null, discoveryExcluded: false, linkStatus: 'OPEN', createdAt: { gt: since, lte: now },
            ...(missingOnly ? { queueItems: { none: { userId } } } : {}) },
          // Long-running reel extraction can complete after the receipt timestamp.
          ...(!missingOnly ? [{ ownerId: userId, queueItems: { some: { userId, createdAt: { gt: since, lte: now } } } }] : []),
        ],
        ...(after ? { id: { gt: after } } : {}),
      },
      select: {
        id: true, role: true, company: true, ownerId: true, linkStatus: true, sourceType: true,
        applyUrl: true, location: true, skills: true, deadline: true, postedAt: true,
        rawSourceText: true, summary: true, experienceLevel: true, experienceText: true,
        workMode: true, isIndiaEligible: true, minYearsExp: true, maxYearsExp: true, eligibility: true,
      },
      orderBy: { id: 'asc' }, take: 300,
    });
    const inserts = [];
    for (const job of jobs) {
      const saved = byId.get(job.id);
      if (saved && (saved.status !== 'QUEUED' || saved.historyHidden)) continue;
      if (!availableForMatching(job, now)) continue;
      const { decision, matchScore, matchReason } = evaluateMatch(job, candidate, now);
      const watched = !job.ownerId && watching.has(job.company.toLowerCase());
      const eligible = decision === 'eligible' && matchScore >= minimumMatch;
      if (!watched && !eligible) continue;
      const urls = opportunityKeys(job).filter(key => key.startsWith('link:'));
      if (urls.some(key => seen.has(key))) continue;
      if (watched || matchScore >= 80) {
        count++;
        urls.forEach(key => seen.add(key));
      }
      if (eligible && !saved && !job.ownerId && profile) inserts.push({
        userId, jobLeadId: job.id, matchScore, matchReason, ...basicDraft(job, profile.fullName),
      });
    }
    if (inserts.length) await prisma.queueItem.createMany({ data: inserts, skipDuplicates: true });
    if (jobs.length < 300) break;
    after = jobs[jobs.length - 1].id;
  }
  return count;
}
