import { z } from 'zod';
import type { SourceType } from '@prisma/client';
import { webUrl } from '../lib/gemini.js';
export const listing = z.object({
  company: z.string().trim().min(1), role: z.string().trim().min(1), applyUrl: webUrl, sourceUrl: webUrl,
  location: z.string(), description: z.string().default(''), skills: z.array(z.string()).default([]),
  compensation: z.string().nullish(),
  deadline: z.date().nullable().default(null), remote: z.boolean().default(false),
  attribution: z.string().trim().max(100).nullish(),
  workMode: z.enum(['REMOTE', 'HYBRID', 'ONSITE', 'UNKNOWN']).optional(),
  experienceLevel: z.enum(['INTERN', 'FRESHER', 'JUNIOR', 'MID', 'SENIOR', 'UNKNOWN']).optional(),
  experienceText: z.string().trim().max(250).nullish(),
});
export type Listing = z.infer<typeof listing>;
export interface Board {
  key: string; source: SourceType; complete: boolean; load: () => Promise<Listing[]>;
}
export async function json(url: string) {
  const response = await fetch(url, { signal: AbortSignal.timeout(20000), redirect: 'follow' });
  if (!response.ok) throw new Error('Feed returned HTTP ' + response.status);
  return response.json() as Promise<unknown>;
}
export const jobsEnvelope = <T extends z.ZodTypeAny>(schema: T) => z.object({ jobs: z.array(schema) });

