import type { CandidateProfile, JobLead } from '@prisma/client';
import { z } from 'zod';
import { extract } from './gemini.js';

const aiMatchItemSchema = z.object({
  jobId: z.string().min(1),
  matchScore: z.number().int().min(0).max(100),
  verdict: z.enum(['STRONG_FIT', 'GOOD_FIT', 'PARTIAL_FIT', 'WEAK_FIT']),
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
  'id' | 'role' | 'company' | 'location' | 'workMode' | 'experienceLevel' | 'experienceText' | 'skills' | 'summary' | 'rawSourceText' | 'eligibility'
>;

const verdictLabel: Record<z.infer<typeof aiMatchItemSchema>['verdict'], string> = {
  STRONG_FIT: 'Strong fit',
  GOOD_FIT: 'Good fit',
  PARTIAL_FIT: 'Partial fit',
  WEAK_FIT: 'Weak fit',
};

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

export async function aiRankJobs(
  key: string,
  profile: AiProfile | null,
  jobs: AiJob[],
): Promise<Map<string, { matchScore: number; matchReason: string }>> {
  const results = new Map<string, { matchScore: number; matchReason: string }>();
  if (!key.trim() || !profile || !jobs.length) return results;

  const batch = jobs.slice(0, 12).map(job => ({
    jobId: job.id,
    role: job.role,
    company: job.company,
    location: job.location,
    workMode: job.workMode,
    experienceLevel: job.experienceLevel,
    experienceText: job.experienceText || null,
    skills: job.skills.slice(0, 20),
    eligibility: job.eligibility || null,
    description: (job.summary || job.rawSourceText || '').slice(0, 1200),
  }));

  try {
    const parsed = await extract(
      key.trim(),
      'Evaluate how well this candidate fits each job posting using ONLY stated facts. Score each job 0-100 using: 45% required technical stack & resume/project evidence, 30% role & domain alignment (unrelated specialties like sales, support, HR, finance, or mismatched engineering disciplines must score below 40 even if generic tools overlap), 15% experience & seniority fit, 10% work mode & location fit. Return each jobId with its matchScore, verdict, concise evidence items from the resume/projects, and honest gaps.',
      [{ text: JSON.stringify({ candidate: candidateContext(profile), jobs: batch }) }],
      aiMatchResponseSchema,
    );

    const validIds = new Set(batch.map(j => j.jobId));
    for (const item of parsed.matches) {
      if (!validIds.has(item.jobId)) continue;
      const lines = [`AI Fit: ${verdictLabel[item.verdict]} (${item.matchScore}%)`];
      if (item.evidence.length) lines.push('Evidence: ' + item.evidence.join('; '));
      if (item.gaps.length) lines.push('Gaps: ' + item.gaps.join('; '));
      results.set(item.jobId, {
        matchScore: item.matchScore,
        matchReason: lines.join('\n'),
      });
    }
  } catch {
    // Fall back silently to deterministic rank() when Gemini is unavailable or rate-limited.
  }
  return results;
}
