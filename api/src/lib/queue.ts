import { z } from 'zod';
import type { CandidateProfile, JobLead } from '@prisma/client';
import { prisma } from './prisma.js';
import { decryptSecret } from './crypto.js';
import { extract } from './gemini.js';
export const draftSchema = z.object({ coldEmailSubject: z.string().trim().min(1).max(200), coldEmailBody: z.string().trim().min(1).max(3000), referralDmBody: z.string().trim().min(1).max(1500) }).strict();
export function rank(job: JobLead, p: CandidateProfile | null) {
  const description = [job.role, job.rawSourceText, ...job.skills].join(' ').toLowerCase();
  const skills = p?.skills.filter(s => description.includes(s.toLowerCase())).slice(0, 5) || [];
  const words = job.role.toLowerCase().split(/\W+/);
  const role = p?.targetRoles.some(r => r.toLowerCase().split(/\W+/).filter(w => w.length > 2).some(w => words.includes(w)));
  const mode = p?.workModes.includes(job.workMode) && job.workMode !== 'UNKNOWN';
  const reasons = [...(role ? ['target role'] : []), ...(mode ? ['work preference'] : []), ...skills];
  return { matchScore: Math.min(100, (job.ownerId ? 30 : 10) + (role ? 35 : 0) + (mode ? 10 : 0) + Math.min(40, skills.length * 12)), matchReason: reasons.length ? 'Matches ' + reasons.join(', ') + '.' : job.ownerId ? 'Saved by you.' : 'Recently listed on ' + job.sourceType + '.' };
}
export function basicDraft(job: Pick<JobLead,'role'|'company'>, name: string) {
  return { coldEmailSubject: 'Interest in the ' + job.role + ' role', coldEmailBody: 'Hello ' + job.company + ' team,\n\nI’m interested in your ' + job.role + ' opening. Could we discuss the role and the experience you are looking for?\n\nThank you,\n' + name, referralDmBody: 'Hi! I’m interested in the ' + job.role + ' position at ' + job.company + '. Would you be open to discussing the team or a referral? Thanks, ' + name };
}
export async function prepareQueues() {
  const global = await prisma.jobLead.findMany({ where: { ownerId: null, linkStatus: 'OPEN' }, orderBy: { scrapedAt: 'desc' } });
  const users = await prisma.user.findMany({ select: { id: true, name: true, profile: true, geminiApiKeyEnc: true } });
  let failures = 0;
  for (const user of users) {
    const existing = await prisma.queueItem.findMany({ where: { userId: user.id }, include: { jobLead: true } });
    const byLead = new Map(existing.map(i => [i.jobLeadId, i]));
    const candidates = global.filter(j => !byLead.has(j.id) || byLead.get(j.id)?.status === 'QUEUED').map(job => ({ job, ...rank(job, user.profile) })).sort((a,b) => b.matchScore - a.matchScore).slice(0, 6);
    for (const { jobLead: job, status } of existing) if (job.ownerId === user.id && status === 'QUEUED' && job.linkStatus !== 'EXPIRED') candidates.push({ job, ...rank(job, user.profile) });
    for (const { job, ...match } of candidates) {
      const existingItem = byLead.get(job.id);
      const fallback = basicDraft(job, user.profile?.fullName || user.name);
      let draft = existingItem?.coldEmailBody ? undefined : fallback;
      if (user.geminiApiKeyEnc && (!existingItem?.coldEmailBody || existingItem.coldEmailBody === fallback.coldEmailBody)) {
        try {
          draft = await extract(decryptSecret(user.geminiApiKeyEnc), 'Write a short first-person cold email and referral DM for this candidate and job. Use only supplied facts.', [{ text: JSON.stringify({ candidate: { name: user.profile?.fullName || user.name, skills: user.profile?.skills, targetRoles: user.profile?.targetRoles }, job: { company: job.company, role: job.role, skills: job.skills, description: job.rawSourceText?.slice(0,2000) } }) }], draftSchema);
        } catch { failures++; }
      }
      await prisma.queueItem.upsert({ where: { userId_jobLeadId: { userId: user.id, jobLeadId: job.id } }, create: { userId: user.id, jobLeadId: job.id, ...match, ...(draft || fallback) }, update: { ...match, ...draft } });
    }
  }
  return failures;
}
export async function wakeSnoozed(userId?: string) {
  await prisma.queueItem.updateMany({ where: { userId, status: 'SNOOZED', snoozedUntil: { lte: new Date() } }, data: { status: 'QUEUED', snoozedUntil: null } });
}
