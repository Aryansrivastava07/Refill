import { env } from '../config/env.js';

export function buildCandidateEmbeddingText(profile: {
  targetRoles: string[];
  experienceLevel: string;
  yearsOfExperience: number | null;
  skills: string[];
  workModes: string[];
  location: string;
  parsedJson?: unknown;
}): string {
  const parsed = profile.parsedJson && typeof profile.parsedJson === 'object'
    ? (profile.parsedJson as { projects?: unknown[] })
    : null;
  const projects = Array.isArray(parsed?.projects)
    ? parsed.projects.filter((p): p is string => typeof p === 'string' && p.trim().length > 0).slice(0, 5)
    : [];

  return [
    `Roles: ${profile.targetRoles.join(', ') || 'Software Engineer'}`,
    `Level: ${profile.experienceLevel} (${profile.yearsOfExperience != null ? `${profile.yearsOfExperience} yrs` : 'unspecified'})`,
    `Skills: ${profile.skills.slice(0, 25).join(', ')}`,
    `Work modes: ${profile.workModes.filter(m => m !== 'UNKNOWN').join(', ') || 'Any'}`,
    `Location: ${profile.location || 'India'}`,
    projects.length ? `Projects: ${projects.join(' ; ')}` : '',
  ]
    .filter(Boolean)
    .join(' | ')
    .slice(0, 3000);
}

export async function generateEmbedding(text: string, apiKey?: string): Promise<number[] | null> {
  const clean = text.trim();
  const key = (apiKey || env.GEMINI_API_KEY).trim();
  if (!clean || !key) return null;

  try {
    const response = await fetch(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-001:embedContent',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': key,
        },
        signal: AbortSignal.timeout(15000),
        body: JSON.stringify({
          model: 'models/gemini-embedding-001',
          content: { parts: [{ text: clean }] },
          outputDimensionality: 768,
        }),
      },
    );
    if (!response.ok) {
      await response.body?.cancel();
      return null;
    }
    const data = (await response.json().catch(() => null)) as { embedding?: { values?: unknown } } | null;
    const rawValues = data?.embedding?.values;
    if (!Array.isArray(rawValues) || rawValues.length !== 768) return null;
    const vector = rawValues.map(Number);
    return vector.every(Number.isFinite) ? vector : null;
  } catch {
    return null;
  }
}

export function toPgVectorLiteral(vec: number[]): string {
  if (!vec.length || !vec.every(n => typeof n === 'number' && Number.isFinite(n))) {
    throw new Error('Invalid embedding vector.');
  }
  return '[' + vec.map(n => n.toFixed(7)).join(',') + ']';
}
