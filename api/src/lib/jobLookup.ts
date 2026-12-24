import { z } from 'zod';
import { env } from '../config/env.js';
import { ashby, greenhouse, lever } from '../scrapers/ats.js';
import type { Listing } from '../scrapers/shared.js';
import { decodeHtml, extractAnchorLinks, fallbackLeadFromSource, fetchPageHtml, isKnownJobPortalUrl,
  isSocialPostUrl, pickBestExternalApplyUrl, searchApplyUrlCandidates } from './publicPost.js';
import { webUrl } from './gemini.js';

type Identity = { company: string; role: string; location?: string };
type Lookup = Identity & { sourceUrl?: string | null; sourceText?: string | null; extractedApplyUrl?: string | null };
type Dependencies = {
  search?: typeof searchApplyUrlCandidates;
  fetchPage?: (url: string) => Promise<{ html: string; finalUrl: string }>;
  boards?: (company: string) => Promise<Listing[]>;
  catalogue?: (company: string, role: string) => Promise<string>;
};
const unknown = /^(?:unknown|unspecified|n\/a|instagram reel|forwarded clip|saved lead|shared post|employer|saved hiring (?:reel|post)|forwarded hiring clip|[\w.-]+\.(?:com|org|in|me))$/i;
const known = (value: string) => !!value.trim() && !unknown.test(value.trim());
const clean = (s: string) => s.toLowerCase().replace(/\b(front|back|full)[ -](end|stack)\b/g, '$1$2')
  .replace(/\bsr\b/g, 'senior').replace(/\bjr\b/g, 'junior').replace(/[^a-z0-9]+/g, ' ').trim();
const words = (s: string) => clean(s).split(' ').filter(x => x && !['at', 'the', 'and', 'of', 'for', 'in'].includes(x));
const companyKey = (s: string) => clean(s).replace(/\b(?:pvt|private|ltd|limited|inc|llc|corporation)\b/g, '').replace(/\s/g, '');
const usable = (url: string) => webUrl.safeParse(url).success && !isSocialPostUrl(url);
const cities = (s: string): string[] => clean(s).replace(/bangalore/g, 'bengaluru').match(/\b(?:bengaluru|pune|mumbai|hyderabad|delhi|gurugram|chennai|noida|kolkata)\b/g) || [];

export function applicationDate(value?: string | null): Date | null {
  if (!value) return null;
  const v = value.trim().replace(/(\d)(st|nd|rd|th)\b/gi, '$1');
  if (/^\d{4}-\d\d-\d\dT/i.test(v)) {
    const time = new Date(/(?:Z|[+-]\d\d:?\d\d)$/i.test(v) ? v : v + '+05:30');
    return Number.isFinite(time.getTime()) ? time : null;
  }
  let day = v;
  const numeric = v.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (numeric) day = [numeric[3], numeric[2].padStart(2, '0'), numeric[1].padStart(2, '0')].join('-');
  else if (/[a-z]/i.test(v) && /\b\d{4}\b/.test(v)) {
    const stamp = Date.parse(v + ' UTC');
    if (!Number.isFinite(stamp)) return null;
    day = new Date(stamp).toISOString().slice(0, 10);
  }
  return z.string().date().safeParse(day).success ? new Date(day + 'T23:59:59.999+05:30') : null;
}

export function statedDeadline(text: string) {
  const date = text.match(/\b(?:application deadline|deadline|apply (?:by|till|before|until)|last date(?: (?:to apply|for (?:applications?|registration)))?|closing date|applications? close[sd]?(?: on)?|end date)\s*(?:is\s*)?[:–—-]?\s*(\d{4}-\d\d-\d\d(?:T[\d:.]+(?:Z|[+-]\d\d:?\d\d)?)?|\d{1,2}[/-]\d{1,2}[/-]\d{4}|\d{1,2}(?:st|nd|rd|th)?\s+[a-z]{3,9},?\s+\d{4}|[a-z]{3,9}\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{4})/i);
  return applicationDate(date?.[1]);
}

const posting = z.object({
  '@type': z.union([z.literal('JobPosting'), z.array(z.string()).refine(a => a.includes('JobPosting'))]),
  title: z.string(), hiringOrganization: z.object({ name: z.string() }),
  description: z.string().nullish(), validThrough: z.string().nullish(), datePosted: z.string().nullish(),
  jobLocation: z.unknown(), jobLocationType: z.string().nullish(), skills: z.unknown(),
  baseSalary: z.unknown(), experienceRequirements: z.unknown(), qualifications: z.unknown(),
  responsibilities: z.unknown(), educationRequirements: z.unknown(), employmentType: z.unknown(),
});
type Posting = z.infer<typeof posting>;
function postings(html: string) {
  const jobs: Posting[] = [];
  function visit(value: unknown, depth = 0) {
    if (!value || typeof value !== 'object' || depth > 6) return;
    if (Array.isArray(value)) { for (const child of value) visit(child, depth + 1); return; }
    const node = value as Record<string, unknown>;
    if (node['@type']) {
      const result = posting.safeParse(node);
      if (result.success) jobs.push(result.data);
    }
    for (const key of ['@graph', 'mainEntity', 'itemListElement', 'item']) visit(node[key], depth + 1);
  }
  for (const block of html.matchAll(/<script\b[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try { visit(JSON.parse(block[1])); } catch { /* Some sites also emit broken analytics markup. */ }
  }
  return jobs;
}

function strings(value: unknown): string {
  if (Array.isArray(value)) return value.map(strings).filter(Boolean).join(', ');
  return typeof value === 'string' ? decodeHtml(value) : '';
}
function salary(value: unknown) {
  const result = z.object({ currency: z.string(), value: z.object({
    minValue: z.number().optional(), maxValue: z.number().optional(), value: z.number().optional(), unitText: z.string().optional(),
  }) }).safeParse(value);
  if (!result.success) return '';
  const { currency, value: amount } = result.data;
  const range = [amount.value ?? amount.minValue, amount.maxValue].filter(n => n != null).join('–');
  return range ? currency + ' ' + range + (amount.unitText ? ' / ' + amount.unitText.toLowerCase() : '') : '';
}

export function parseJobPage(html: string, url: string, input: Identity, linked = false) {
  if (!html || !usable(url)) return null;
  return matchListing(postings(html), html, url, input, linked);
}

function matchListing(records: Posting[], html: string, url: string, input: Identity, linked: boolean) {
  // A search or index page cannot establish which job an application link belongs to.
  if (records.length > 1) return null;
  const job = records[0];
  const text = decodeHtml(html.replace(/<(script|style|noscript|nav|footer)\b[^>]*>[\s\S]*?<\/\1>/gi, ' '));
  const heading = decodeHtml(html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || '');
  const title = decodeHtml(html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '');
  const role = job?.title || heading || title;
  const company = job?.hiringOrganization.name || input.company;
  if (!role || !known(company)) return null;
  if (known(input.company) && companyKey(company) !== companyKey(input.company)) return null;
  if (!job) {
    const brand = companyKey(company);
    const domain = new URL(url).hostname.split('.');
    if (!brand || !((' ' + clean(title + ' ' + heading) + ' ').includes(' ' + clean(company) + ' ') || domain.includes(brand))) return null;
    if (!isKnownJobPortalUrl(url) && !domain.includes(brand)) return null;
    if (!/\b(apply|responsibilities|qualifications|requirements|job description)\b/i.test(text)) return null;
  }
  if (known(input.role)) {
    const tokens = words(role);
    if (!words(input.role).length || !words(input.role).every(word => tokens.includes(word))) return null;
    if (!linked && /\b(senior|staff|intern|junior|lead|principal)\b/i.test(role) &&
        !/\b(senior|staff|intern|junior|lead|principal)\b/i.test(input.role)) return null;
  } else if (!linked || !job) return null;
  const places = [job?.jobLocation].flat().map(p => {
    const address = z.object({ address: z.object({ addressLocality: z.string().optional(), addressRegion: z.string().optional() }) }).safeParse(p);
    return address.success ? address.data.address.addressLocality || address.data.address.addressRegion : '';
  }).filter(Boolean).join(', ');
  const description = decodeHtml(job?.description || '') || text;
  const details = [description, strings(job?.responsibilities), strings(job?.experienceRequirements),
    strings(job?.qualifications), strings(job?.educationRequirements), strings(job?.skills), strings(job?.employmentType)].filter(Boolean).join('\n');
  const fallback = fallbackLeadFromSource(details, url);
  const location = places || fallback.location;
  const expected = cities(input.location || '');
  if (expected.length && cities(location).length && !cities(location).some(city => expected.includes(city))) return null;
  const deadline = applicationDate(job?.validThrough) ?? statedDeadline(details) ?? statedDeadline(text);
  const closed = /\b(?:no longer accepting applications|applications (?:are |have )?closed|position (?:has been |is )?filled|job (?:has )?expired)\b/i.test(description + ' ' + text);
  const experience = details.match(/\b(\d{1,2})(?:\s*(?:-|–|to)\s*(\d{1,2}))?\+?\s*(?:years?|yrs?)\b/i);
  return {
    company, role: job?.title || input.role, location, applyUrl: url, deadline, closed,
    postedAt: job?.datePosted && Number.isFinite(Date.parse(job.datePosted)) ? new Date(job.datePosted) : null, summary: description.slice(0, 1400),
    compensation: salary(job?.baseSalary) || fallback.compensation,
    experienceText: strings(job?.experienceRequirements) || fallback.experienceText || experience?.[0] || '',
    minYearsExp: experience ? Number(experience[1]) : undefined, maxYearsExp: experience?.[2] ? Number(experience[2]) : undefined,
    eligibility: [strings(job?.qualifications), strings(job?.educationRequirements)].filter(Boolean).join('; ').slice(0, 2000),
    workMode: job?.jobLocationType === 'TELECOMMUTE' ? 'REMOTE' as const : fallback.workMode,
    experienceLevel: fallback.experienceLevel, recruiterEmail: fallback.recruiterEmail,
    skills: [...new Set([...strings(job?.skills).split(/[,;]\s*/).filter(Boolean), ...fallback.skills])].slice(0, 50),
    details: details.slice(0, 16000), structured: Boolean(job),
  };
}

export async function employerOpenings(company: string) {
  const feeds = [
    ...(env.ENABLE_GREENHOUSE ? env.GREENHOUSE_SLUGS.map(greenhouse) : []),
    ...(env.ENABLE_LEVER ? env.LEVER_SLUGS.map(lever) : []),
    ...(env.ENABLE_ASHBY ? env.ASHBY_SLUGS.map(ashby) : []),
  ].filter(feed => companyKey(feed.key.split('/')[1]) === companyKey(company));
  return (await Promise.all(feeds.map(feed => feed.load().catch(() => [])))).flat();
}

function boardMatch(rows: Listing[], input: Identity) {
  const matching = rows.filter(row => clean(row.role) === clean(input.role) &&
    companyKey(row.company) === companyKey(input.company) && usable(row.applyUrl));
  const expected = cities(input.location || '');
  const local = matching.filter(row => cities(row.location).some(city => expected.includes(city)));
  const candidates = local.length ? local : matching;
  if (candidates.length !== 1) return null;
  const row = candidates[0];
  const job = matchListing([{
    '@type': 'JobPosting', title: row.role, hiringOrganization: { name: input.company },
    description: row.description, jobLocation: { address: { addressLocality: row.location } },
    skills: row.skills, jobLocationType: row.remote ? 'TELECOMMUTE' : undefined,
  }], '', row.applyUrl, input, false);
  if (!job) return null;
  return { ...job, compensation: row.compensation || job.compensation, deadline: row.deadline || job.deadline };
}

export async function lookupJob(input: Lookup, deps: Dependencies = {}) {
  const { company, role, location, sourceUrl, sourceText } = input;
  const search = deps.search ?? searchApplyUrlCandidates;
  const read = deps.fetchPage ?? fetchPageHtml;
  const identity = known(company) && known(role) && !/https?:|@/.test(company + role);
  const direct = [...new Set([pickBestExternalApplyUrl(sourceText, sourceUrl), sourceUrl, input.extractedApplyUrl])]
    .filter((u): u is string => !!u && usable(u) && (u !== sourceUrl || isKnownJobPortalUrl(u)));
  const seen = new Set<string>();
  async function inspect(url: string, linked: boolean, follow = true): Promise<ReturnType<typeof parseJobPage>> {
    if (!usable(url) || seen.has(url) || seen.size >= 8) return null;
    seen.add(url);
    try {
      const page = await read(url);
      if (!usable(page.finalUrl)) return null;
      const result = parseJobPage(page.html, page.finalUrl, input, linked);
      if (result || !follow) return result;
      const next = extractAnchorLinks(page.html, page.finalUrl).find(a => isKnownJobPortalUrl(a.url) &&
        (/apply/i.test(a.label) || words(role).every(w => words(a.label).includes(w))));
      return next ? inspect(next.url, linked, false) : null;
    } catch { return null; }
  }

  function employerPage(url: string) {
    const host = new URL(url).hostname;
    return /(?:^|\.)(greenhouse\.io|lever\.co|ashbyhq\.com|myworkdayjobs\.com|smartrecruiters\.com|workable\.com)$/i.test(host)
      || host.split('.').includes(companyKey(company));
  }
  const [linked, board, catalogue, web] = await Promise.all([
    Promise.all(direct.slice(0, 2).map(url => inspect(url, true))),
    identity && deps.boards ? deps.boards(company).then(rows => boardMatch(rows, input)).catch(() => null) : null,
    identity && deps.catalogue ? deps.catalogue(company, role).then(url => inspect(url, false)).catch(() => null) : null,
    identity ? search(company.slice(0, 120), role.slice(0, 140), location?.slice(0, 80)).then(async hits => {
      const score = (url: string) => employerPage(url) ? 2 : Number(isKnownJobPortalUrl(url));
      const candidates = hits.filter(h => usable(h.url)).sort((a, b) => score(b.url) - score(a.url));
      return Promise.all(candidates.slice(0, 4).map(h => inspect(h.url, false)));
    }).catch(() => []) : [],
  ]);
  // A deadline on a repost can belong to a different requisition with the same title.
  const official = linked.find(r => r && employerPage(r.applyUrl));
  if (official) return official;
  if (board) return board;
  const remaining = [catalogue, ...web];
  return remaining.find(r => r && employerPage(r.applyUrl)) ?? linked.find(Boolean)
    ?? remaining.find(r => r?.structured) ?? remaining.find(Boolean) ?? null;
}
