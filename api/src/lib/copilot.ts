import { z } from 'zod';
import { candidateSkills, evaluateMatch, skillKey } from './matching.js';

type Job = Parameters<typeof evaluateMatch>[0] & { company: string; linkStatus: string; deadline: Date | null };
type Profile = NonNullable<Parameters<typeof evaluateMatch>[1]>;

export const adviceSchema = z.object({
  assessment: z.string().trim().min(1).max(900),
  resume: z.array(z.string().trim().min(1).max(500)).min(1).max(4),
  practice: z.string().trim().min(1).max(600),
  letter: z.string().trim().min(1).max(3500),
  questions: z.array(z.string().trim().min(1).max(450)).min(3).max(5),
  followup: z.string().trim().min(1).max(1000),
});

export function assess(job: Job, profile: Profile, applied: boolean, now = new Date()) {
  const match = evaluateMatch(job, profile, now);
  const known = candidateSkills(profile);
  const skills = [...new Map(job.skills.map(s => [skillKey(s), s])).values()];
  const matched = skills.filter(s => known.has(skillKey(s)));
  const gaps = skills.filter(s => !known.has(skillKey(s)));
  const closed = job.linkStatus === 'EXPIRED' || !!(job.deadline && job.deadline <= now);
  const verdict = applied ? 'Already applied' : closed ? 'Closed' : match.decision === 'excluded' ? 'Skip'
    : match.decision === 'eligible' && match.matchScore >= 70 && job.linkStatus === 'OPEN' && !match.stretch ? 'Apply' : 'Consider';
  const topic = matched[0] || job.role;
  const focus = gaps[0] || skills[0] || job.role;
  const role = job.role + ' at ' + job.company;
  const evidence = matched.length ? ' My background includes ' + matched.slice(0, 4).join(', ') + '.' : '';
  const advice: z.infer<typeof adviceSchema> = {
    assessment: match.matchReason,
    resume: [
      'Lead with your most relevant project for ' + role + '. Explain your contribution and a result you can verify.',
      ...(matched.length ? ['Show how you used ' + matched.slice(0, 3).join(', ') + ' in that project.'] : []),
    ],
    practice: 'Build a small example around ' + focus + '. Document one design trade-off, how you tested it and what you would change.',
    letter: 'Dear ' + job.company + ' hiring team,\n\nI am interested in the ' + job.role + ' position.' + evidence +
      ' I would welcome the opportunity to discuss how I could contribute to your team and what you expect from this role in the first few months.\n\nThank you for considering my application.',
    questions: ['Which project best prepares you for ' + role + '?', 'How would you evaluate a trade-off involving ' + topic + '?',
      'How would you demonstrate progress with ' + focus + ' in your first month?'],
    followup: 'Hello ' + job.company + ' team,\n\nI wanted to follow up on the ' + job.role +
      ' position. Could you share the next steps or let me know if additional information would be helpful? Thank you.',
  };
  return { verdict, score: match.decision === 'review' ? null : match.matchScore,
    reason: match.matchReason, matched, gaps, advice };
}

// Share only in-flight or recent results for the same user and input revisions.
const cache = new Map<string, { until: number; result: Promise<unknown> }>();
export async function cachedReport<T>(id: string, generate: () => Promise<T>): Promise<T> {
  const now = Date.now();
  for (const [key, entry] of cache) if (entry.until <= now) cache.delete(key);
  const hit = cache.get(id);
  if (hit) return hit.result as Promise<T>;
  if (cache.size >= 100) cache.delete(cache.keys().next().value!);
  const result = generate();
  cache.set(id, { until: now + 15 * 60_000, result });
  try { return await result; }
  catch (error) {
    if (cache.get(id)?.result === result) cache.delete(id);
    throw error;
  }
}
