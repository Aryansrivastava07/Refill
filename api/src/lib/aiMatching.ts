import type { CandidateProfile, JobLead } from '@prisma/client';
import { z } from 'zod';
import { extract } from './gemini.js';

const aiMatchItemSchema = z.object({
  jobId: z.string().min(1),
  evidence: z.array(z.string().trim().min(1).max(240)).max(3),
  gaps: z.array(z.string().trim().min(1).max(240)).max(3),
});

const aiMatchResponseSchema = z.object({
  matches: z.array(aiMatchItemSchema).max(20),
});

export type AiProfile = Pick<
  CandidateProfile,
  'fullName' | 'targetRoles' | 'skills' | 'experienceLevel' | 'yearsOfExperience' | 'workModes' | 'location' | 'rawResumeText' | 'parsedJson'
>;

export type AiJob = Pick<
  JobLead,
  'id' | 'role' | 'company' | 'location' | 'workMode' | 'experienceLevel' | 'experienceText' | 'minYearsExp' | 'maxYearsExp' | 'skills' | 'summary' | 'rawSourceText' | 'eligibility'
>;

function candidateContext(profile: AiProfile) {
  const parsed = profile.parsedJson as { projects?: string[] } | null;
  return {
    targetRoles: profile.targetRoles,
    skills: profile.skills,
    experienceLevel: profile.experienceLevel,
    yearsOfExperience: profile.yearsOfExperience,
    workModes: profile.workModes,
    location: profile.location,
    projects: Array.isArray(parsed?.projects) ? parsed.projects.slice(0, 8) : [],
    resumeExcerpt: (profile.rawResumeText || '').slice(0, 3500),
  };
}

export async function jobMatchEvidence(
  key: string,
  profile: AiProfile | null,
  jobs: AiJob[],
): Promise<Map<string, string>> {
  const results = new Map<string, string>();
  if (!key.trim() || !profile || !jobs.length) return results;

  const batch = jobs.slice(0, 12).map(job => ({
    jobId: job.id,
    role: job.role,
    company: job.company,
    location: job.location,
    workMode: job.workMode,
    experienceLevel: job.experienceLevel,
    experienceText: job.experienceText || null,
    minYearsExp: job.minYearsExp ?? null,
    maxYearsExp: job.maxYearsExp ?? null,
    skills: job.skills.slice(0, 20),
    eligibility: job.eligibility || null,
    description: (job.summary || job.rawSourceText || '').slice(0, 1200),
  }));

  try {
    const parsed = await extract(
      key.trim(),
      'For each jobId identify specific skills evidenced by the resume or projects and any missing qualifications. Use only stated facts. Return evidence and gaps. The application computes eligibility and score separately.',
      [{ text: JSON.stringify({ candidate: candidateContext(profile), jobs: batch }) }],
      aiMatchResponseSchema,
    );

    const validIds = new Set(batch.map(j => j.jobId));
    for (const item of parsed.matches) {
      if (!validIds.has(item.jobId)) continue;
      const lines: string[] = [];
      if (item.evidence.length) lines.push('Evidence: ' + item.evidence.join('; '));
      if (item.gaps.length) lines.push('Gaps: ' + item.gaps.join('; '));
      if (lines.length) results.set(item.jobId, lines.join('\n'));
    }
  } catch {
    // Fall back silently to deterministic rank() when Gemini is unavailable or rate-limited.
  }
  return results;
}
