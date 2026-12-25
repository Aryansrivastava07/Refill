import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { searchWebJobs, webUrl } from './gemini.js';
import { classifyJobRegion, isExplicitForeignLocationQuery, selectIndiaPreferredMix } from './indiaPreference.js';
import { jobDetails } from './jobDetails.js';
import { leadKey } from './leadKey.js';
import { excludedFromDiscovery } from './cataloguePolicy.js';
import { prisma } from './prisma.js';
import {
  fetchIndeedIndiaJobs,
  fetchInternshalaJobs,
  fetchNaukriJobs,
  fetchTimesJobs,
  fetchUnstopJobs,
} from '../scrapers/indiaBoards.js';
import type { Listing } from '../scrapers/shared.js';

export type WorkMode = 'REMOTE' | 'HYBRID' | 'ONSITE' | 'UNKNOWN';
export type ExperienceLevel = 'INTERN' | 'FRESHER' | 'JUNIOR' | 'MID' | 'SENIOR' | 'UNKNOWN';

export type SearchIntent = {
  rawQuery: string;
  keywords: string[];
  skills: string[];
  locations: string[];
  workModes: Array<'REMOTE' | 'HYBRID' | 'ONSITE'>;
  experienceLevels: Array<'INTERN' | 'FRESHER' | 'JUNIOR' | 'MID' | 'SENIOR'>;
};

export type SearchCandidate = {
  createdAt?: Date;
  recruiterEmail?: string | null;
  deadline?: Date | null;
  id: string;
  role: string;
  company: string;
  location: string;
  sourceType: string;
  sourceUrl: string | null;
  applyUrl: string;
  attribution: string | null;
  workMode: string;
  experienceLevel: string;
  experienceText: string | null;
  compensation: string | null;
  normalizedRole?: string | null;
  minYearsExp?: number | null;
  maxYearsExp?: number | null;
  salaryMinLpa?: number | null;
  salaryMaxLpa?: number | null;
  summary: string | null;
  rawSourceText: string | null;
  eligibility: string | null;
  skills: string[];
};

export type SearchResult = Omit<SearchCandidate, 'rawSourceText'> & {
  relevanceScore: number;
  matchHighlights: string[];
  origin: 'open_jobs' | 'web_crawl';
};

export type NaturalSearchResponse = {
  query: string;
  intent: Omit<SearchIntent, 'rawQuery'>;
  source: 'open_jobs' | 'web_crawl' | 'none';
  openCheckedCount: number;
  crawledSources: string[];
  results: SearchResult[];
};

const skillAliases: Record<string, string> = {
  reactjs: 'react',
  'react.js': 'react',
  nodejs: 'node',
  'node.js': 'node',
  nextjs: 'next.js',
  'next.js': 'next.js',
  vuejs: 'vue',
  'vue.js': 'vue',
  postgres: 'postgresql',
  js: 'javascript',
  ts: 'typescript',
  k8s: 'kubernetes',
  golang: 'go',
  tailwind: 'tailwindcss',
  'tailwind css': 'tailwindcss',
};

const knownSkills = [
  'react native', 'spring boot', 'tailwind css', 'machine learning', 'data science', 'ui/ux',
  'react', 'typescript', 'javascript', 'next.js', 'nextjs', 'node.js', 'nodejs', 'angular',
  'vue', 'svelte', 'python', 'java', 'go', 'golang', 'rust', 'ruby', 'rails', 'php', 'laravel',
  'swift', 'kotlin', 'flutter', 'django', 'fastapi', 'flask', 'spring', 'express', 'graphql',
  'rest', 'html', 'css', 'tailwindcss', 'redux', 'sql', 'postgresql', 'postgres', 'mysql',
  'sqlite', 'mongodb', 'redis', 'kafka', 'rabbitmq', 'docker', 'kubernetes', 'k8s', 'terraform',
  'aws', 'gcp', 'azure', 'linux', 'git', 'ci/cd', 'playwright', 'cypress', 'jest', 'pytorch',
  'tensorflow', 'figma', 'excel', 'salesforce', 'llm', 'ai',
];

const locationAliases: Record<string, string[]> = {
  india: ['india', 'bengaluru', 'bangalore', 'mumbai', 'delhi', 'ncr', 'gurgaon', 'gurugram', 'noida', 'hyderabad', 'pune', 'chennai', 'kolkata', 'apac'],
  bangalore: ['bangalore', 'bengaluru'],
  bengaluru: ['bengaluru', 'bangalore'],
  gurgaon: ['gurgaon', 'gurugram'],
  gurugram: ['gurugram', 'gurgaon'],
  delhi: ['delhi', 'ncr', 'new delhi', 'gurgaon', 'gurugram', 'noida'],
  usa: ['usa', 'united states', 'us', 'americas', 'north america'],
  us: ['us', 'usa', 'united states'],
  uk: ['uk', 'united kingdom', 'london', 'britain'],
  london: ['london', 'uk', 'united kingdom'],
  europe: ['europe', 'eu', 'emea', 'germany', 'berlin', 'france', 'netherlands', 'spain'],
  worldwide: ['worldwide', 'anywhere', 'global', 'remote'],
  anywhere: ['anywhere', 'worldwide', 'global'],
};

const knownLocations = new Set([
  'india', 'bengaluru', 'bangalore', 'mumbai', 'delhi', 'ncr', 'gurgaon', 'gurugram', 'noida',
  'hyderabad', 'pune', 'chennai', 'kolkata', 'ahmedabad', 'usa', 'us', 'uk', 'london',
  'europe', 'germany', 'berlin', 'canada', 'toronto', 'singapore', 'dubai', 'apac', 'emea',
  'worldwide', 'anywhere', 'global',
]);

const stopWords = new Set([
  'a', 'an', 'the', 'and', 'or', 'for', 'in', 'at', 'on', 'to', 'of', 'with', 'by', 'from',
  'find', 'search', 'show', 'get', 'list', 'give', 'me', 'i', 'want', 'need', 'looking',
  'job', 'jobs', 'role', 'roles', 'opening', 'openings', 'position', 'positions', 'opportunity',
  'opportunities', 'work', 'career', 'careers', 'paying', 'pay', 'salary', 'ctc', 'lpa',
  'please', 'any', 'good', 'best', 'top', 'latest', 'new', 'open', 'available', 'that',
  'require', 'requires', 'required', 'using', 'based', 'near', 'company', 'companies', 'startup',
  'startups', 'hiring', 'who', 'are', 'is', 'can', 'apply',
]);

const workModeTokens = new Set(['remote', 'wfh', 'hybrid', 'onsite', 'on-site', 'in-office']);
const levelTokens = new Set(['intern', 'internship', 'fresher', 'freshers', 'graduate', 'junior', 'jr', 'mid', 'mid-level', 'senior', 'sr', 'staff', 'lead', 'principal', 'entry', 'entry-level']);

function normalizeSkill(value: string) {
  const key = value.trim().toLowerCase();
  return skillAliases[key] ?? key;
}

function cleanText(raw: string | null | undefined) {
  return (raw || '')
    .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/<\/?[a-z][^>]*>/gi, ' ')
    .replace(/&(?:nbsp|#160);/gi, ' ').replace(/&amp;/gi, '&')
    .replace(/&(?:ndash|mdash);/gi, '–')
    .replace(/\s+/g, ' ').trim();
}

function escapeRegex(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasTerm(haystack: string, term: string) {
  const clean = term.trim().toLowerCase();
  if (!clean) return false;
  if (/^[a-z0-9]+$/i.test(clean)) {
    return new RegExp(`\\b${escapeRegex(clean)}\\b`, 'i').test(haystack);
  }
  return haystack.toLowerCase().includes(clean);
}

export function parseNaturalQuery(query: string): SearchIntent {
  const lower = query.toLowerCase().trim();
  const workModes: SearchIntent['workModes'] = [];
  if (/\b(?:remote|wfh|work[\s-]from[\s-]home)\b/i.test(lower)) workModes.push('REMOTE');
  if (/\bhybrid\b/i.test(lower)) workModes.push('HYBRID');
  if (/\b(?:on[\s-]?site|in[\s-]?office)\b/i.test(lower)) workModes.push('ONSITE');

  const experienceLevels: SearchIntent['experienceLevels'] = [];
  if (/\b(?:intern|internship|interns)\b/i.test(lower)) experienceLevels.push('INTERN');
  if (/\b(?:fresher|freshers|new[\s-]grad|entry[\s-]?level|graduate)\b/i.test(lower)) experienceLevels.push('FRESHER');
  if (/\b(?:junior|jr)\b/i.test(lower)) experienceLevels.push('JUNIOR');
  if (/\b(?:mid|mid[\s-]?level|intermediate)\b/i.test(lower)) experienceLevels.push('MID');
  if (/\b(?:senior|sr|staff|principal)\b/i.test(lower)) experienceLevels.push('SENIOR');

  const skillsSet = new Set<string>();
  for (const skill of knownSkills) {
    if (hasTerm(lower, skill)) skillsSet.add(normalizeSkill(skill));
  }

  const locationsSet = new Set<string>();
  const rawTokens = lower.replace(/[,;|()]/g, ' ').split(/\s+/).filter(Boolean);
  for (const token of rawTokens) {
    if (knownLocations.has(token)) locationsSet.add(token);
  }

  const keywordsSet = new Set<string>();
  for (const token of rawTokens) {
    if (stopWords.has(token) || workModeTokens.has(token) || levelTokens.has(token) || knownLocations.has(token)) continue;
    const normalized = token.replace(/^[-./]+|[-./]+$/g, '');
    if (normalized.length < 2) continue;
    if (normalized === 'dev' || normalized === 'devs' || normalized === 'developer' || normalized === 'developers') {
      keywordsSet.add('engineer');
      keywordsSet.add('developer');
      continue;
    }
    if (normalized === 'fullstack') {
      keywordsSet.add('full');
      keywordsSet.add('stack');
      keywordsSet.add('fullstack');
      continue;
    }
    if (normalized === 'frontend') {
      keywordsSet.add('frontend');
      keywordsSet.add('front-end');
      continue;
    }
    if (normalized === 'backend') {
      keywordsSet.add('backend');
      keywordsSet.add('back-end');
      continue;
    }
    if (!skillsSet.has(normalizeSkill(normalized))) keywordsSet.add(normalized);
  }

  return {
    rawQuery: query.trim(),
    keywords: [...keywordsSet],
    skills: [...skillsSet],
    locations: [...locationsSet],
    workModes,
    experienceLevels,
  };
}

export function scoreSearchMatch(job: SearchCandidate, intent: SearchIntent): { score: number; highlights: string[] } {
  const roleLower = job.role.toLowerCase();
  const companyLower = job.company.toLowerCase();
  const locationLower = [job.location, job.eligibility].filter(Boolean).join(' ').toLowerCase();
  const descLower = cleanText([job.summary, job.rawSourceText, job.experienceText, job.compensation].filter(Boolean).join(' ')).toLowerCase();
  const jobSkills = new Set(job.skills.map(normalizeSkill));
  const fullText = `${roleLower} ${companyLower} ${locationLower} ${descLower} ${[...jobSkills].join(' ')}`;

  if (intent.workModes.length > 0 && job.workMode !== 'UNKNOWN' && !intent.workModes.includes(job.workMode as 'REMOTE' | 'HYBRID' | 'ONSITE')) {
    return { score: 0, highlights: [] };
  }

  if (intent.experienceLevels.includes('INTERN') && job.experienceLevel === 'SENIOR' && !/\bintern\b/i.test(roleLower)) {
    return { score: 0, highlights: [] };
  }

  const highlights: string[] = [];
  let score = 0;

  // 1. Skills matching (up to 40 pts)
  const matchedSkills: string[] = [];
  for (const skill of intent.skills) {
    if (jobSkills.has(skill) || hasTerm(fullText, skill)) {
      matchedSkills.push(skill);
    }
  }
  if (intent.skills.length > 0) {
    score += Math.round((40 * matchedSkills.length) / intent.skills.length);
    if (matchedSkills.length) highlights.push('Skills: ' + matchedSkills.join(', '));
  }

  // 2. Keywords / Role matching (up to 40 pts)
  const matchedKeywords: string[] = [];
  let roleHits = 0;
  for (const kw of intent.keywords) {
    const inRole = hasTerm(roleLower, kw) || hasTerm(companyLower, kw);
    const inBody = inRole || hasTerm(fullText, kw);
    if (inRole) roleHits++;
    if (inBody) matchedKeywords.push(kw);
  }
  if (intent.keywords.length > 0) {
    const keywordPoints = Math.round((30 * matchedKeywords.length) / intent.keywords.length);
    const roleBonus = roleHits > 0 ? Math.min(10, roleHits * 5) : 0;
    score += keywordPoints + roleBonus;
    if (matchedKeywords.length) highlights.push('Keywords: ' + matchedKeywords.slice(0, 4).join(', '));
  }

  // Core relevance guard:
  // 1) If the user specified skills, at least one requested skill must match.
  if (intent.skills.length > 0 && matchedSkills.length === 0) {
    return { score: 0, highlights: [] };
  }
  // 2) If keywords were provided (and no skills matched), require at least one specific (non-generic) keyword hit
  //    or all keywords matched.
  const genericFamilyWords = new Set(['engineer', 'developer', 'manager', 'specialist', 'analyst', 'designer', 'lead']);
  if (intent.keywords.length > 0 && matchedSkills.length === 0) {
    const hasSpecificHit = matchedKeywords.some(k => !genericFamilyWords.has(k));
    if (!hasSpecificHit && matchedKeywords.length < intent.keywords.length) {
      return { score: 0, highlights: [] };
    }
    if (matchedKeywords.length === 0) {
      return { score: 0, highlights: [] };
    }
  }

  // 3. Work mode match (+10 pts)
  if (intent.workModes.length > 0) {
    const matchesMode = intent.workModes.includes(job.workMode as 'REMOTE' | 'HYBRID' | 'ONSITE') ||
      intent.workModes.some(m => hasTerm(fullText, m.toLowerCase()));
    if (matchesMode) {
      score += 10;
      highlights.push(intent.workModes[0][0] + intent.workModes[0].slice(1).toLowerCase());
    }
  }

  // 4. Experience level match (+10 pts)
  if (intent.experienceLevels.length > 0) {
    const matchesLevel = intent.experienceLevels.includes(job.experienceLevel as SearchIntent['experienceLevels'][number]) ||
      intent.experienceLevels.some(lvl => hasTerm(roleLower + ' ' + descLower, lvl.toLowerCase()));
    if (matchesLevel) {
      score += 10;
      highlights.push('Level: ' + intent.experienceLevels[0].toLowerCase());
    }
  }

  // 5. Location match (+10 pts; enforce when specific region requested, prefer India up to 90% when unspecified)
  const foreignRequested = isExplicitForeignLocationQuery(intent.locations);
  const region = classifyJobRegion(job);
  if (intent.locations.length > 0) {
    const specificLocations = intent.locations.filter(l => !['worldwide', 'anywhere', 'global'].includes(l));
    const matchesLoc = intent.locations.some(loc => {
      const aliases = Object.hasOwn(locationAliases, loc) ? locationAliases[loc] : [loc];
      return aliases.some(alias => hasTerm(locationLower, alias));
    });
    const worldwideOpen = /\b(?:worldwide|anywhere|global)\b/i.test(locationLower) && !/\b(?:except|excluding|outside)\b/i.test(locationLower);
    if (matchesLoc) {
      score += 10;
      highlights.push('Location: ' + (job.location || intent.locations[0]));
    } else if (worldwideOpen && intent.locations.includes('india')) {
      score += 6;
      highlights.push('Worldwide / India eligible');
    } else if (specificLocations.length > 0 && locationLower && !/remote|unspecified/.test(locationLower)) {
      return { score: 0, highlights: [] };
    }
  } else if (!foreignRequested) {
    if (region === 'INDIA') {
      score += 10;
      highlights.push('India preferred');
    } else if (region === 'GLOBAL_ELIGIBLE') {
      score += 4;
    } else {
      return { score: 0, highlights: [] };
    }
  }

  const normalizedScore = Math.min(100, score);
  const minimum = intent.skills.length > 0 || intent.keywords.length > 0 ? 25 : 10;
  return normalizedScore >= minimum ? { score: normalizedScore, highlights } : { score: 0, highlights: [] };
}

async function fetchJsonSafe(url: string) {
  const response = await fetch(url, { signal: AbortSignal.timeout(9000), redirect: 'follow' });
  if (!response.ok) throw new Error('HTTP ' + response.status);
  return response.json() as Promise<unknown>;
}

function inferWorkMode(text: string, remoteFlag?: boolean | null): WorkMode {
  if (remoteFlag) return 'REMOTE';
  if (/\bremote\b/i.test(text)) return 'REMOTE';
  if (/\bhybrid\b/i.test(text)) return 'HYBRID';
  if (/\b(?:onsite|on-site|in-office)\b/i.test(text)) return 'ONSITE';
  return 'UNKNOWN';
}

function inferExperienceLevel(title: string, description: string): ExperienceLevel {
  const combined = title + ' ' + description.slice(0, 600);
  if (/\b(?:intern|internship)\b/i.test(title)) return 'INTERN';
  if (/\b(?:fresher|new grad|entry[- ]level)\b/i.test(combined)) return 'FRESHER';
  if (/\b(?:junior|jr\.?)\b/i.test(title)) return 'JUNIOR';
  if (/\b(?:senior|sr\.?|staff|principal|lead)\b/i.test(title)) return 'SENIOR';
  if (/\bmid[- ]level\b/i.test(combined)) return 'MID';
  return 'UNKNOWN';
}

function toResult(candidate: SearchCandidate, score: number, highlights: string[], origin: 'open_jobs' | 'web_crawl'): SearchResult {
  const details = jobDetails({
    rawSourceText: candidate.rawSourceText,
    summary: candidate.summary,
    compensation: candidate.compensation,
    experienceText: candidate.experienceText,
    experienceLevel: candidate.experienceLevel,
    skills: candidate.skills,
  });
  return {
    id: candidate.id,
    createdAt: candidate.createdAt ?? (origin === 'web_crawl' ? new Date() : undefined),
    recruiterEmail: candidate.recruiterEmail,
    role: candidate.role,
    company: candidate.company,
    location: candidate.location,
    sourceType: candidate.sourceType,
    sourceUrl: candidate.sourceUrl,
    applyUrl: candidate.applyUrl,
    attribution: candidate.attribution,
    workMode: candidate.workMode,
    experienceLevel: candidate.experienceLevel,
    normalizedRole: candidate.normalizedRole ?? null,
    deadline: candidate.deadline,
    minYearsExp: candidate.minYearsExp ?? null,
    maxYearsExp: candidate.maxYearsExp ?? null,
    salaryMinLpa: candidate.salaryMinLpa ?? null,
    salaryMaxLpa: candidate.salaryMaxLpa ?? null,
    eligibility: candidate.eligibility,
    skills: details.skills,
    summary: details.summary,
    compensation: details.compensation,
    experienceText: details.experienceText,
    relevanceScore: score,
    matchHighlights: highlights,
    origin,
  };
}

async function crawlHimalayas(intent: SearchIntent): Promise<SearchCandidate[]> {
  const terms = [...intent.skills, ...intent.keywords].slice(0, 4).join(' ') || intent.rawQuery;
  const url = new URL('https://himalayas.app/jobs/api/search');
  url.searchParams.set('q', terms);
  if (!isExplicitForeignLocationQuery(intent.locations)) {
    url.searchParams.set('country', 'IN');
  }
  const schema = z.object({
    jobs: z.array(z.object({
      title: z.string(),
      companyName: z.string(),
      expiryDate: z.coerce.number().nullish().catch(null),
      applicationLink: z.string(),
      guid: z.string(),
      locationRestrictions: z.array(z.string()).nullish(),
      categories: z.array(z.string()).optional(),
      excerpt: z.string().optional(),
      description: z.string().optional(),
    })),
  });
  const data = schema.parse(await fetchJsonSafe(url.toString()));
  return data.jobs.flatMap((j, idx) => {
    if (!webUrl.safeParse(j.applicationLink).success) return [];
    const sourceUrl = webUrl.safeParse(new URL(j.guid, 'https://himalayas.app').href).success
      ? new URL(j.guid, 'https://himalayas.app').href
      : j.applicationLink;
    const raw = j.description || j.excerpt || '';
    const location = j.locationRestrictions?.join(', ') || 'Worldwide';
    return [{
      id: 'web-himalayas-' + idx + '-' + leadKey(j.companyName, j.title, j.applicationLink).slice(0, 12),
      role: j.title,
      company: j.companyName,
      location,
      sourceType: 'HIMALAYAS',
      sourceUrl,
      applyUrl: j.applicationLink,
      attribution: 'Himalayas',
      deadline: j.expiryDate ? new Date(j.expiryDate * 1000) : null,
      workMode: 'REMOTE',
      experienceLevel: inferExperienceLevel(j.title, raw),
      experienceText: null,
      compensation: null,
      summary: null,
      rawSourceText: raw,
      eligibility: location,
      skills: j.categories || [],
    }];
  });
}

async function crawlJobicy(intent: SearchIntent): Promise<SearchCandidate[]> {
  const tags = [...intent.skills, ...intent.keywords].slice(0, 3).join(',');
  const url = new URL('https://jobicy.com/api/v2/remote-jobs');
  url.searchParams.set('count', '30');
  if (!isExplicitForeignLocationQuery(intent.locations)) url.searchParams.set('geo', 'india');
  if (tags.length >= 2) url.searchParams.set('tag', tags.slice(0, 120));
  const schema = z.object({
    jobs: z.array(z.object({
      id: z.union([z.string(), z.number()]).optional(),
      url: z.string(),
      jobTitle: z.string(),
      companyName: z.string(),
      jobGeo: z.string().optional(),
      jobLevel: z.string().optional(),
      jobExcerpt: z.string().optional(),
      jobDescription: z.string().optional(),
      annualSalaryMin: z.union([z.string(), z.number()]).nullish(),
      annualSalaryMax: z.union([z.string(), z.number()]).nullish(),
      salaryCurrency: z.string().nullish(),
    })),
  });
  const data = schema.parse(await fetchJsonSafe(url.toString()));
  return data.jobs.flatMap((j, idx) => {
    if (!webUrl.safeParse(j.url).success) return [];
    const raw = j.jobDescription || j.jobExcerpt || '';
    const comp = j.annualSalaryMin && j.annualSalaryMax
      ? `${j.salaryCurrency || 'USD'} ${j.annualSalaryMin}–${j.annualSalaryMax} / yr`
      : null;
    return [{
      id: 'web-jobicy-' + (j.id ?? idx),
      role: cleanText(j.jobTitle),
      company: cleanText(j.companyName),
      location: j.jobGeo || 'Remote',
      sourceType: 'MANUAL',
      sourceUrl: j.url,
      applyUrl: j.url,
      attribution: 'Jobicy',
      workMode: 'REMOTE',
      experienceLevel: inferExperienceLevel(j.jobTitle, (j.jobLevel || '') + ' ' + raw),
      experienceText: j.jobLevel || null,
      compensation: comp,
      summary: j.jobExcerpt ? cleanText(j.jobExcerpt) : null,
      rawSourceText: raw,
      eligibility: j.jobGeo || null,
      skills: [],
    }];
  });
}

async function crawlArbeitnow(): Promise<SearchCandidate[]> {
  const schema = z.object({
    data: z.array(z.object({
      slug: z.string().optional(),
      company_name: z.string(),
      title: z.string(),
      description: z.string().optional(),
      remote: z.boolean().optional(),
      url: z.string(),
      tags: z.array(z.string()).optional(),
      location: z.string().optional(),
    })),
  });
  const res = schema.parse(await fetchJsonSafe('https://www.arbeitnow.com/api/job-board-api'));
  return res.data.flatMap((j, idx) => {
    if (!webUrl.safeParse(j.url).success) return [];
    const location = j.location || (j.remote ? 'Remote' : 'Unspecified');
    return [{
      id: 'web-arbeitnow-' + (j.slug || idx),
      role: j.title,
      company: j.company_name,
      location,
      sourceType: 'MANUAL',
      sourceUrl: j.url,
      applyUrl: j.url,
      attribution: 'Arbeitnow',
      workMode: inferWorkMode(location, j.remote),
      experienceLevel: inferExperienceLevel(j.title, j.description || ''),
      experienceText: null,
      compensation: null,
      summary: null,
      rawSourceText: j.description || '',
      eligibility: location,
      skills: j.tags || [],
    }];
  });
}

async function crawlRemotive(): Promise<SearchCandidate[]> {
  const schema = z.object({
    jobs: z.array(z.object({
      id: z.union([z.string(), z.number()]).optional(),
      title: z.string(),
      company_name: z.string(),
      url: z.string(),
      candidate_required_location: z.string().optional(),
      salary: z.string().nullish(),
      tags: z.array(z.string()).optional(),
      description: z.string().optional(),
    })),
  });
  const res = schema.parse(await fetchJsonSafe('https://remotive.com/api/remote-jobs?limit=80'));
  return res.jobs.flatMap((j, idx) => {
    if (!webUrl.safeParse(j.url).success) return [];
    const location = j.candidate_required_location || 'Worldwide';
    return [{
      id: 'web-remotive-' + (j.id ?? idx),
      role: j.title,
      company: j.company_name,
      location,
      sourceType: 'REMOTIVE',
      sourceUrl: j.url,
      applyUrl: j.url,
      attribution: 'Remotive',
      workMode: 'REMOTE',
      experienceLevel: inferExperienceLevel(j.title, j.description || ''),
      experienceText: null,
      compensation: j.salary ? 'Salary ' + j.salary : null,
      summary: null,
      rawSourceText: j.description || '',
      eligibility: location,
      skills: j.tags || [],
    }];
  });
}

async function crawlGeminiSearch(geminiKey: string, query: string): Promise<SearchCandidate[]> {
  const rows = await searchWebJobs(geminiKey, query);
  return rows.flatMap((j, idx) => {
    const applyUrl = j.applyUrl || j.sourceUrl || '';
    if (!applyUrl || !webUrl.safeParse(applyUrl).success) return [];
    const sourceUrl = j.sourceUrl && webUrl.safeParse(j.sourceUrl).success ? j.sourceUrl : applyUrl;
    return [{
      id: 'web-search-' + idx + '-' + leadKey(j.company, j.role, applyUrl).slice(0, 12),
      role: j.role,
      company: j.company,
      location: j.location || (j.workMode === 'REMOTE' ? 'Remote' : 'Unspecified'),
      sourceType: 'MANUAL',
      sourceUrl,
      applyUrl,
      attribution: 'Web search',
      workMode: String(j.workMode || 'UNKNOWN'),
      experienceLevel: String(j.experienceLevel || 'UNKNOWN'),
      experienceText: j.experienceText || null,
      compensation: j.compensation || null,
      summary: j.summary || null,
      rawSourceText: j.summary || null,
      eligibility: j.location || null,
      skills: Array.isArray(j.skills) ? j.skills : [],
    }];
  });
}

function boardListingsToCandidates(prefix: string, items: Listing[], fallbackAttribution: string): SearchCandidate[] {
  return items.map((j, idx) => ({
    id: `web-${prefix}-${idx}-${leadKey(j.company, j.role, j.applyUrl).slice(0, 10)}`,
    role: j.role,
    company: j.company,
    location: j.location,
    sourceType: 'MANUAL',
    sourceUrl: j.sourceUrl,
    applyUrl: j.applyUrl,
    attribution: j.attribution ?? fallbackAttribution,
    workMode: j.workMode ?? (j.remote ? 'REMOTE' : 'UNKNOWN'),
    experienceLevel: j.experienceLevel ?? inferExperienceLevel(j.role, j.description),
    deadline: j.deadline,
    experienceText: j.experienceText ?? null,
    compensation: j.compensation ?? null,
    summary: j.description ? cleanText(j.description).slice(0, 360) : null,
    rawSourceText: j.description || null,
    eligibility: j.location || null,
    skills: j.skills || [],
  }));
}

export async function crawlWebJobs(intent: SearchIntent, geminiKey = ''): Promise<{ candidates: SearchCandidate[]; crawledSources: string[] }> {
  const foreignRequested = isExplicitForeignLocationQuery(intent.locations);
  const terms = [...intent.skills, ...intent.keywords].slice(0, 4).join(' ') || intent.rawQuery;
  const tasks: Array<{ name: string; run: Promise<SearchCandidate[]> }> = [
    ...(!foreignRequested
      ? [
          { name: 'Naukri', run: fetchNaukriJobs(terms).then(rows => boardListingsToCandidates('naukri', rows, 'Naukri')) },
          { name: 'Indeed India', run: fetchIndeedIndiaJobs(terms).then(rows => boardListingsToCandidates('indeed', rows, 'Indeed India')) },
          { name: 'Unstop', run: fetchUnstopJobs(terms).then(rows => boardListingsToCandidates('unstop', rows, 'Unstop')) },
          { name: 'Internshala', run: fetchInternshalaJobs(terms).then(rows => boardListingsToCandidates('internshala', rows, 'Internshala')) },
          { name: 'TimesJobs', run: fetchTimesJobs(terms).then(rows => boardListingsToCandidates('timesjobs', rows, 'TimesJobs')) },
        ]
      : []),
    { name: 'Himalayas', run: crawlHimalayas(intent) },
    { name: 'Jobicy', run: crawlJobicy(intent) },
    ...(foreignRequested ? [{ name: 'Arbeitnow', run: crawlArbeitnow() }] : []),
    { name: 'Remotive', run: crawlRemotive() },
  ];
  if (geminiKey.trim()) {
    tasks.push({ name: 'Web search', run: crawlGeminiSearch(geminiKey.trim(), intent.rawQuery) });
  }

  const settled = await Promise.allSettled(tasks.map(t => t.run));
  const crawledSources: string[] = [];
  const candidates: SearchCandidate[] = [];
  settled.forEach((result, idx) => {
    if (result.status === 'fulfilled') {
      crawledSources.push(tasks[idx].name);
      candidates.push(...result.value);
    }
  });
  return { candidates, crawledSources };
}

export type SearchDependencies = {
  loadOpenJobs?: () => Promise<SearchCandidate[]>;
  crawlWeb?: (intent: SearchIntent, geminiKey: string) => Promise<{ candidates: SearchCandidate[]; crawledSources: string[] }>;
};

async function defaultLoadOpenJobs(intent: SearchIntent, after?: { scrapedAt: Date; id: string }) {
  const terms = intent.skills.length
    ? [...intent.skills, ...Object.keys(skillAliases).filter(alias => intent.skills.includes(skillAliases[alias]))]
    : intent.keywords;
  const matches = terms.map(term => Prisma.sql`discovery_text(role, company, location, eligibility,
    summary, "rawSourceText", "experienceText", compensation, skills)
    LIKE ${'%' + term.replace(/[!%_]/g, '!$&') + '%'} ESCAPE '!'`);
  return prisma.$queryRaw<Array<SearchCandidate & { scrapedAt: Date }>>`
    SELECT id, deadline, "createdAt", "recruiterEmail", "scrapedAt", role, company, location, "sourceType", "sourceUrl", "applyUrl", attribution,
      "workMode", "experienceLevel", "experienceText", compensation, "normalizedRole",
      "minYearsExp", "maxYearsExp", "salaryMinLpa", "salaryMaxLpa", summary, "rawSourceText", eligibility, skills
    FROM "JobLead"
    WHERE "ownerId" IS NULL AND NOT "discoveryExcluded" AND "linkStatus" = 'OPEN' AND (deadline IS NULL OR deadline > NOW())
      ${matches.length ? Prisma.sql`AND (${Prisma.join(matches, ' OR ')})` : Prisma.empty}
      ${after ? Prisma.sql`AND ("scrapedAt", id) < (${after.scrapedAt}, ${after.id})` : Prisma.empty}
    ORDER BY "scrapedAt" DESC, id DESC LIMIT 500`;
}

function collectMatches(candidates: SearchCandidate[], intent: SearchIntent, origin: 'open_jobs' | 'web_crawl',
  seen: Set<string>, groups: Map<string, SearchResult[]>) {
  for (const job of candidates) {
    if ((job.deadline && job.deadline.getTime() <= Date.now()) || excludedFromDiscovery(job.role)) continue;
    let key: string;
    try {
      key = leadKey(job.company, job.role, job.applyUrl || job.sourceUrl || job.id);
    } catch {
      continue;
    }
    if (seen.has(key)) continue;
    const { score, highlights } = scoreSearchMatch(job, intent);
    if (score <= 0) continue;
    seen.add(key);
    const result = toResult(job, score, highlights, origin);
    const region = classifyJobRegion(result);
    const group = groups.get(region) ?? [];
    group.push(result);
    groups.set(region, group);
  }
  for (const group of groups.values()) {
    group.sort((a, b) => b.relevanceScore - a.relevanceScore);
    group.splice(30);
  }
}

function selectMatches(groups: Map<string, SearchResult[]>, intent: SearchIntent) {
  const sorted = [...groups.values()].flat().sort((a, b) => b.relevanceScore - a.relevanceScore);
  if (isExplicitForeignLocationQuery(intent.locations)) {
    return sorted.slice(0, 30);
  }
  return selectIndiaPreferredMix(sorted, item => classifyJobRegion(item), {
    limit: 30,
    targetIndiaRatio: 0.9,
    allowGlobalFallbackWhenEmpty: true,
  });
}

export async function naturalLanguageJobSearch(
  options: { query: string; forceWeb?: boolean; geminiKey?: string },
  deps: SearchDependencies = {},
): Promise<NaturalSearchResponse> {
  const intent = parseNaturalQuery(options.query);
  const { rawQuery: _raw, ...publicIntent } = intent;
  const crawl = deps.crawlWeb ?? crawlWebJobs;

  const local = new Map<string, SearchResult[]>();
  let openCheckedCount = 0;
  try {
    if (!options.forceWeb) {
      const seen = new Set<string>();
      if (deps.loadOpenJobs) {
        const batch = await deps.loadOpenJobs();
        openCheckedCount = batch.length;
        collectMatches(batch, intent, 'open_jobs', seen, local);
      } else {
        let cursor: { scrapedAt: Date; id: string } | undefined;
        do {
          const batch = await defaultLoadOpenJobs(intent, cursor);
          collectMatches(batch, intent, 'open_jobs', seen, local);
          openCheckedCount += batch.length;
          cursor = batch.length === 500 ? batch[batch.length - 1] : undefined;
        } while (cursor);
      }
    }
  } catch (err) {
    console.warn('[nlSearch:openJobs]', err instanceof Error ? err.message : 'Unable to query open jobs');
  }
  if (!options.forceWeb && openCheckedCount > 0) {
    const openMatches = selectMatches(local, intent);
    if (openMatches.length > 0) {
      return {
        query: options.query.trim(),
        intent: publicIntent,
        source: 'open_jobs',
        openCheckedCount,
        crawledSources: [],
        results: openMatches,
      };
    }
  }

  const { candidates, crawledSources } = await crawl(intent, options.geminiKey || '');
  const web = new Map<string, SearchResult[]>();
  collectMatches(candidates, intent, 'web_crawl', new Set(), web);
  const webMatches = selectMatches(web, intent);
  return {
    query: options.query.trim(),
    intent: publicIntent,
    source: webMatches.length > 0 ? 'web_crawl' : 'none',
    openCheckedCount,
    crawledSources,
    results: webMatches,
  };
}
