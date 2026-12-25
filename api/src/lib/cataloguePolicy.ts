import { readFileSync } from 'node:fs';

const rules = JSON.parse(readFileSync(new URL('../../../worker/config/catalogue.json', import.meta.url), 'utf8'));
const technical = new RegExp(rules.technical.join('|'), 'i');
const blocked = new RegExp(rules.nontechnical, 'i');
const senior = new RegExp(rules.senior, 'i');
const duration = new RegExp(rules.experience, 'gi');
const optional = new RegExp(rules.preferred, 'i');
const required = new RegExp(rules.required, 'i');

type Listing = {
  role: string; minYearsExp?: number | null; experienceLevel?: string | null;
  experienceText?: string | null; eligibility?: string | null; rawSourceText?: string | null;
  summary?: string | null;
};

export function excludedFromDiscovery(job: Listing | string): boolean {
  const j = typeof job === 'string' ? { role: job } : job;
  const title = j.role.normalize('NFKC').replace(/[-_/.–—]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (blocked.test(title) || !technical.test(title)) return true;
  let minimum = j.minYearsExp ?? null;
  for (const text of [j.role, j.experienceText, j.eligibility, j.rawSourceText, j.summary]) {
    if (!text) continue;
    const clean = text.replace(/&(?:ndash|mdash);/gi, '-').replace(/&nbsp;/gi, ' ').replace(/<[^>]+>/g, ' ');
    for (const line of clean.split(/[\n;!?]|(?<!\d)\.\s+|,\s+(?=\D*\d)/)) {
      if (optional.test(line)) continue;
      for (const [phrase, qualifier, years] of line.matchAll(duration)) {
        if (/^(up to|at most|max|no more)/i.test(qualifier || '')) continue;
        if (text !== j.role && text !== j.experienceText && !required.test(line) && !phrase.includes('+')) continue;
        const n = Number(years);
        if (/^(more than|over)$/i.test(qualifier || '') && n >= rules.maximumRequiredYears) return true;
        minimum = Math.max(minimum ?? 0, n);
      }
    }
  }
  return minimum != null ? minimum > rules.maximumRequiredYears
    : senior.test(title) || ['SENIOR', 'STAFF'].includes(j.experienceLevel || '');
}

export const catalogueMessage = 'Only technical roles requiring at most 3 years of experience are accepted.';
