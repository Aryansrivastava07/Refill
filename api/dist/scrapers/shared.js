import { z } from 'zod';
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
export async function json(url) {
    const response = await fetch(url, { signal: AbortSignal.timeout(20000), redirect: 'follow' });
    if (!response.ok)
        throw new Error('Feed returned HTTP ' + response.status);
    return response.json();
}
export const jobsEnvelope = (schema) => z.object({ jobs: z.array(schema) });
