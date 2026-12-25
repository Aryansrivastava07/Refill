import { z } from 'zod';
import { searchGroundedText, type GroundingChunk } from './gemini.js';
import { parseLlmJson } from './llmJson.js';

export type ContactCategory = 'MANAGER' | 'PEER' | 'RECRUITER' | 'EMPLOYEE';

export type CandidateContext = {
  fullName?: string;
  experienceLevel?: string;
  yearsOfExperience?: number | null;
  skills?: string[];
  projects?: string[];
};

export type ReferralContact = {
  id: string;
  name: string;
  headline: string;
  company: string;
  location: string;
  category: ContactCategory;
  linkedinUrl: string | null;
  linkedinSearchUrl: string;
  githubUrl?: string;
  avatarUrl?: string;
  source: 'google_grounded' | 'github';
  verifiedProfileUrl: boolean;
  matchReason: string;
  connectNote: string;
  dmMessage: string;
};

export type ReferralSearchLink = {
  id: 'managers' | 'peers' | 'recruiters' | 'xray';
  label: string;
  description: string;
  url: string;
};

export type ReferralSearchResult = {
  company: string;
  role: string;
  location: string;
  contacts: ReferralContact[];
  searchLinks: ReferralSearchLink[];
  sourcesUsed: string[];
  notice?: string;
  defaultNote: string;
  defaultDm: string;
};

type RawContactCandidate = {
  name: string;
  headline: string;
  location: string;
  category?: ContactCategory;
  linkedinUrl: string | null;
  linkedinSearchUrl?: string;
  githubUrl?: string;
  avatarUrl?: string;
  source: 'google_grounded' | 'github';
  verifiedProfileUrl: boolean;
  matchReason: string;
  fromOrgMember?: boolean;
};

type CachedCompanyDiscovery = {
  expiresAt: number;
  contacts: RawContactCandidate[];
  sourcesUsed: string[];
  notice?: string;
  usedGemini: boolean;
};

const CACHE_TTL_MS = 30 * 60 * 1000;
const MAX_CACHE_ENTRIES = 150;
const discoveryCache = new Map<string, CachedCompanyDiscovery>();

const RESERVED_LINKEDIN_SLUGS = new Set([
  'dir', 'pub', 'company', 'jobs', 'school', 'showcase', 'groups', 'events',
  'johndoe', 'john-doe', 'janedoe', 'jane-doe', 'example', 'sample', 'test',
  'your-name', 'first-last', 'firstname-lastname', 'username', 'user', 'profile',
]);

const COMPANY_SUFFIX_RE = /\b(?:inc\.?|ltd\.?|pvt\.?|private|limited|llp|llc|corp\.?|corporation|technologies|technology|solutions|india|labs|systems)\b/gi;
const RECRUITER_RE = /\b(recruit(?:er|ing|ment)|talent\s+acquisition|\bta\b|sourcer|people\s+(?:partner|ops|operations)|human\s+resources|\bhr\b|campus\s+hiring)\b/i;
const MANAGER_RE = /\b(engineering\s+manager|tech(?:nical)?\s+lead|\bem\b|\bsdm\b|software\s+development\s+manager|director(?:\s+of)?\s+eng|head\s+of\s+eng|vp\s+(?:of\s+)?eng|chief\s+technology|cto|founder|co-founder|team\s+lead|staff\s+engineer|principal\s+engineer|architect)\b/i;
const PEER_TECH_RE = /\b(software\s+engineer|developer|\bsde\b|programmer|member\s+of\s+technical\s+staff|\bmts\b|frontend|backend|full[\s-]?stack|devops|sre|platform\s+engineer|data\s+engineer|ml\s+engineer|ai\s+engineer|mobile|android|ios|qa\s+engineer|sdet)\b/i;

const geminiContactsSchema = z.object({
  contacts: z.array(z.object({
    name: z.string().trim().min(2).max(120),
    headline: z.string().trim().max(220).optional(),
    location: z.string().trim().max(120).optional(),
    category: z.enum(['MANAGER', 'PEER', 'RECRUITER', 'EMPLOYEE']).optional(),
    linkedinUrl: z.string().trim().max(500).optional(),
  })).max(20),
});

/** Validates and canonicalizes a personal LinkedIn `/in/<slug>` URL, rejecting non-profile or placeholder paths. */
export function normalizeLinkedInProfileUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim().replace(/[),.;]+$/, '');
  if (!trimmed) return null;
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  if (!URL.canParse(withScheme)) return null;
  const parsed = new URL(withScheme);
  if (!['http:', 'https:'].includes(parsed.protocol)) return null;
  const host = parsed.hostname.toLowerCase();
  if (host !== 'linkedin.com' && !host.endsWith('.linkedin.com')) return null;

  const match = parsed.pathname.match(/^\/in\/([^/?#]+)(?:\/|$)/i);
  if (!match?.[1]) return null;
  let slug = match[1].trim();
  try {
    slug = decodeURIComponent(slug);
  } catch {
    return null;
  }
  const cleanSlug = slug.replace(/\/+$/, '');
  if (cleanSlug.length < 3 || cleanSlug.length > 100) return null;
  if (!/^[\p{L}\p{N}._-]+$/u.test(cleanSlug)) return null;
  if (RESERVED_LINKEDIN_SLUGS.has(cleanSlug.toLowerCase())) return null;
  if (/^(?:john|jane)[-_]doe(?:[-_]\d+)?$/i.test(cleanSlug)) return null;

  return `https://www.linkedin.com/in/${encodeURIComponent(cleanSlug)}`;
}

/** Strips legal suffixes, ATS attribution tags, and punctuation to produce a clean company name for search queries. */
export function cleanCompanyQueryName(rawCompany: string): string {
  const noParen = rawCompany.replace(/\([^)]*\)/g, ' ').replace(/^@+/, ' ');
  const cleaned = noParen
    .replace(COMPANY_SUFFIX_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || rawCompany.trim();
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractRoleKeywords(role: string): string[] {
  const stop = new Set([
    'senior', 'junior', 'lead', 'staff', 'principal', 'associate', 'intern',
    'internship', 'fresher', 'trainee', 'engineer', 'developer', 'i', 'ii', 'iii',
    'iv', 'sde', 'l1', 'l2', 'l3', 'and', 'the', 'for', 'with', 'in', 'at', 'of',
  ]);
  return role
    .toLowerCase()
    .split(/[^a-z0-9+.#]+/)
    .map(t => t.trim())
    .filter(t => t.length >= 2 && !stop.has(t));
}

/** Classifies a contact's referral persona relative to the target role. */
export function classifyContactCategory(headline: string, targetRole: string): ContactCategory {
  const text = headline.trim();
  if (!text) return 'EMPLOYEE';
  if (RECRUITER_RE.test(text)) return 'RECRUITER';
  if (MANAGER_RE.test(text)) return 'MANAGER';

  const roleKeywords = extractRoleKeywords(targetRole);
  const lower = text.toLowerCase();
  if (roleKeywords.some(k => lower.includes(k)) || PEER_TECH_RE.test(text)) {
    return 'PEER';
  }
  return 'EMPLOYEE';
}

function isFormerEmployeeMention(text: string, companyCore: string): boolean {
  if (!text || !companyCore) return false;
  const escaped = escapeRegExp(companyCore);
  const formerRe = new RegExp(`\\b(?:ex|former|formerly|previously|prev|past)\\b[^|,;•\\n]{0,32}?[@\\s:/-]${escaped}\\b`, 'i');
  if (!formerRe.test(text)) return false;
  // Treat as former unless another segment explicitly states a current role at the same company.
  const currentRe = new RegExp(`\\b(?:at|@|with)\\s*${escaped}\\b`, 'i');
  return !currentRe.test(text.replace(formerRe, ''));
}

function buildContactSearchUrl(name: string, company: string): string {
  const query = [name.trim(), company.trim()].filter(Boolean).join(' ');
  return `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(query)}`;
}

/** Builds curated LinkedIn People Search & Google X-Ray URLs targeted at the company and role. */
export function buildLinkedInSearchLinks(company: string, role: string, location = ''): ReferralSearchLink[] {
  const coreCompany = cleanCompanyQueryName(company);
  const roleWords = extractRoleKeywords(role).slice(0, 3);
  const roleShort = roleWords.length ? roleWords.join(' OR ') : 'Software Engineer';
  const locHint = /\b(bengaluru|bangalore|india|hyderabad|pune|mumbai|noida|gurugram|gurgaon|chennai|delhi)\b/i.test(location)
    ? (location.match(/bengaluru|bangalore|hyderabad|pune|mumbai|noida|gurugram|gurgaon|chennai|delhi|india/i)?.[0] || 'India')
    : '';
  const locClause = locHint ? ` ${locHint}` : '';

  return [
    {
      id: 'managers',
      label: 'Hiring Managers',
      description: `Engineering Managers & Tech Leads at ${coreCompany}`,
      url: `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(`"${coreCompany}" ("Engineering Manager" OR "Tech Lead" OR "Hiring Manager")${locClause}`)}`,
    },
    {
      id: 'peers',
      label: 'Peer Referrers',
      description: `Current ${roleShort} peers at ${coreCompany}`,
      url: `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(`"${coreCompany}" (${roleShort})${locClause}`)}`,
    },
    {
      id: 'recruiters',
      label: 'Recruiters / TA',
      description: `Technical Recruiters hiring for ${coreCompany}`,
      url: `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(`"${coreCompany}" ("Recruiter" OR "Talent Acquisition")${locClause}`)}`,
    },
    {
      id: 'xray',
      label: 'Google X-Ray',
      description: `Public Google index of LinkedIn profiles at ${coreCompany}`,
      url: `https://www.google.com/search?q=${encodeURIComponent(`site:linkedin.com/in "${coreCompany}" ("Engineering Manager" OR "Recruiter" OR "Software Engineer" OR "${roleShort}")`)}`,
    },
  ];
}

function contactFirstName(name: string): string {
  const cleaned = name.replace(/\b(?:dr|mr|ms|mrs|prof)\.?\s+/gi, '').trim();
  const first = cleaned.split(/\s+/)[0] || '';
  return first.length >= 2 && first.length <= 24 ? first : 'there';
}

function formatCandidateSnippet(candidate?: CandidateContext): string {
  if (!candidate) return '';
  const parts: string[] = [];
  if (typeof candidate.yearsOfExperience === 'number' && candidate.yearsOfExperience >= 0) {
    parts.push(`${candidate.yearsOfExperience}+ yrs exp`);
  } else if (candidate.experienceLevel && candidate.experienceLevel !== 'UNKNOWN') {
    parts.push(candidate.experienceLevel.toLowerCase());
  }
  const topSkills = (candidate.skills || []).map(s => s.trim()).filter(Boolean).slice(0, 3);
  if (topSkills.length) parts.push(topSkills.join(', '));
  return parts.join(' in ');
}

/** Generates a concise <=295-char LinkedIn Connect Note and full referral DM personalized for the contact. */
export function buildPersonalizedMessages(input: {
  contactName?: string;
  company: string;
  role: string;
  category: ContactCategory;
  candidate?: CandidateContext;
}): { connectNote: string; dmMessage: string } {
  const greetingName = input.contactName ? contactFirstName(input.contactName) : 'there';
  const candidateFirst = input.candidate?.fullName ? contactFirstName(input.candidate.fullName) : '';
  const bg = formatCandidateSnippet(input.candidate);
  const intro = candidateFirst
    ? `I'm ${candidateFirst}${bg ? ` (${bg})` : ''}.`
    : bg
      ? `I work with ${bg}.`
      : 'I am reaching out regarding your team.';

  let askShort = `Would you be open to connecting and possibly referring me for ${input.role} at ${input.company}?`;
  if (input.category === 'RECRUITER') {
    askShort = `I applied/saw ${input.role} at ${input.company} and would love to connect & share my resume.`;
  } else if (input.category === 'MANAGER') {
    askShort = `Very interested in ${input.role} on your team at ${input.company}—would love to connect!`;
  }

  let connectNote = `Hi ${greetingName}, ${intro} ${askShort} Thanks!`.replace(/\s+/g, ' ').trim();
  if (connectNote.length > 295) {
    connectNote = `Hi ${greetingName}, ${askShort}${bg ? ` (${bg})` : ''} Thanks!`.replace(/\s+/g, ' ').trim();
  }
  if (connectNote.length > 295) {
    connectNote = connectNote.slice(0, 292).trimEnd() + '...';
  }

  const projectLine = input.candidate?.projects?.[0]
    ? `\n\nRecent work: ${input.candidate.projects[0].slice(0, 140)}.`
    : '';
  const signOff = candidateFirst ? `\n\nBest,\n${input.candidate?.fullName?.trim() || candidateFirst}` : '\n\nThanks in advance!';
  const roleSpecificAsk = input.category === 'RECRUITER'
    ? `I'm very interested in the ${input.role} opening at ${input.company}. Could I share my resume and job link with you for consideration?`
    : `I saw the ${input.role} opening at ${input.company} and my background aligns well with the role. Would you be open to referring me or sharing any advice before I apply?`;

  const dmMessage = `Hi ${greetingName},\n\nHope you're doing well! ${intro} ${roleSpecificAsk}${projectLine}\n\nHappy to send over my resume and the exact job link to make it effortless.${signOff}`;
  return { connectNote, dmMessage };
}

async function resolveRedirectUrl(uri: string, fetchImpl: typeof fetch): Promise<string> {
  if (!uri.includes('vertexaisearch.cloud.google.com/grounding-api-redirect/')) {
    return uri;
  }
  try {
    const res = await fetchImpl(uri, {
      method: 'HEAD',
      redirect: 'manual',
      signal: AbortSignal.timeout(3500),
    });
    const loc = res.headers.get('location');
    if (loc) return loc;
    if (res.status === 405 || res.status === 403) {
      const getRes = await fetchImpl(uri, {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(3500),
      });
      await getRes.body?.cancel();
      return getRes.headers.get('location') || uri;
    }
  } catch {
    return uri;
  }
  return uri;
}

function parseGroundedChunkTitle(title: string): { name: string; headline: string } | null {
  const cleaned = title
    .replace(/\s*[|\-–—]\s*LinkedIn\s*$/i, '')
    .replace(/\s*\.\.\.\s*$/, '')
    .trim();
  if (!cleaned || /^linkedIn$/i.test(cleaned)) return null;
  const parts = cleaned.split(/\s+-\s+|\s+–\s+|\s+—\s+|\s+\|\s+/).map(p => p.trim()).filter(Boolean);
  const name = parts[0] || '';
  if (!name || name.length < 2 || name.length > 80 || /\blinkedin\b/i.test(name)) return null;
  const headline = parts.slice(1).join(' · ');
  return { name, headline };
}

/** Resolves Gemini `google_search` grounding chunks and strictly retains only grounded LinkedIn `/in/` profiles. */
export async function extractGroundedProfiles(params: {
  text: string;
  groundingChunks: GroundingChunk[];
  company: string;
  role: string;
  location?: string;
  fetchImpl?: typeof fetch;
}): Promise<RawContactCandidate[]> {
  const fetchImpl = params.fetchImpl || fetch;
  const companyCore = cleanCompanyQueryName(params.company);

  const resolvedChunks = await Promise.all(
    params.groundingChunks.slice(0, 18).map(async chunk => {
      const resolvedUri = await resolveRedirectUrl(chunk.uri, fetchImpl);
      const canonical = normalizeLinkedInProfileUrl(resolvedUri);
      return canonical ? { canonical, title: chunk.title || '' } : null;
    }),
  );

  const groundedMap = new Map<string, string>();
  for (const item of resolvedChunks) {
    if (item && !groundedMap.has(item.canonical)) {
      groundedMap.set(item.canonical, item.title);
    }
  }

  const verified: RawContactCandidate[] = [];
  const seenUrls = new Set<string>();
  const parsed = parseLlmJson(params.text, geminiContactsSchema);

  if (parsed.ok) {
    for (const c of parsed.data.contacts || []) {
      const headline = c.headline || '';
      const location = c.location || '';
      const canonical = normalizeLinkedInProfileUrl(c.linkedinUrl || '');
      if (!canonical || !groundedMap.has(canonical)) continue;
      if (seenUrls.has(canonical)) continue;
      if (isFormerEmployeeMention(`${c.name} ${headline}`, companyCore)) continue;

      seenUrls.add(canonical);
      const category = c.category || classifyContactCategory(headline, params.role);
      verified.push({
        name: c.name,
        headline: headline || `${category === 'RECRUITER' ? 'Technical Recruiter' : category === 'MANAGER' ? 'Engineering Manager' : 'Software Engineer'} at ${params.company}`,
        location: location || params.location || '',
        category,
        linkedinUrl: canonical,
        linkedinSearchUrl: canonical,
        source: 'google_grounded',
        verifiedProfileUrl: true,
        matchReason: category === 'MANAGER'
          ? `Hiring leader / team manager at ${params.company}`
          : category === 'RECRUITER'
            ? `Recruiter hiring for ${params.company}`
            : `Employee match at ${params.company}`,
      });
    }
  }

  // Also harvest verified LinkedIn profile chunks not emitted cleanly inside JSON.
  for (const [canonical, chunkTitle] of groundedMap.entries()) {
    if (seenUrls.has(canonical)) continue;
    const parsedTitle = parseGroundedChunkTitle(chunkTitle);
    if (!parsedTitle) continue;
    if (isFormerEmployeeMention(`${parsedTitle.name} ${parsedTitle.headline}`, companyCore)) continue;

    seenUrls.add(canonical);
    const category = classifyContactCategory(parsedTitle.headline, params.role);
    verified.push({
      name: parsedTitle.name,
      headline: parsedTitle.headline || `Works at ${params.company}`,
      location: params.location || '',
      category,
      linkedinUrl: canonical,
      linkedinSearchUrl: canonical,
      source: 'google_grounded',
      verifiedProfileUrl: true,
      matchReason: `Verified Google index result for ${params.company}`,
    });
  }

  return verified;
}

async function fetchGeminiGroundedLinkedInContacts(params: {
  college?: string;
  geminiKey: string;
  company: string;
  role: string;
  location: string;
  fetchImpl?: typeof fetch;
}): Promise<{ contacts: RawContactCandidate[]; notice?: string }> {
  const coreCompany = cleanCompanyQueryName(params.company);
  const roleHint = params.role.trim();
  const locHint = params.location.trim();

  const systemInstruction = [
    'You find real public LinkedIn personal profiles (linkedin.com/in/...) using Google Search.',
    'Never guess, fabricate, or modify a LinkedIn URL. Return ONLY exact linkedin.com/in/ URLs seen in search results.',
    'Prefer people currently at the target company across: Hiring Managers / Tech Leads, Peer Engineers matching the role, and Technical Recruiters.',
    'Skip former employees (ex-company) and company/job pages.',
    'Respond with valid JSON matching: {"contacts":[{"name":"...","headline":"...","location":"...","category":"MANAGER|PEER|RECRUITER|EMPLOYEE","linkedinUrl":"https://www.linkedin.com/in/..."}]}.',
  ].join('\n');

  const prompt = [
    `Find up to 10 current LinkedIn profiles (site:linkedin.com/in) of people working at "${coreCompany}"${locHint ? ` near "${locHint}"` : ''} who are best to ask for a referral or hiring help for "${roleHint}".`,
    'Prioritize employees who publicly offer referrals. Include exact wording from their headline only when supported by the source.',
    params.college ? 'Look for alumni of ' + JSON.stringify(params.college) + ' and retain the school name if present in the public headline.' : '',
    'Aim for a mix of:',
    '1. Engineering Managers / Team Leads / Directors (MANAGER)',
    `2. Engineers / ICs in relevant teams matching "${roleHint}" (PEER)`,
    '3. Technical Recruiters / Talent Acquisition (RECRUITER)',
  ].join('\n');

  try {
    const res = await searchGroundedText(params.geminiKey, systemInstruction, prompt);
    const contacts = await extractGroundedProfiles({
      text: res.text,
      groundingChunks: res.groundingChunks,
      company: params.company,
      role: params.role,
      location: params.location,
      fetchImpl: params.fetchImpl,
    });
    return { contacts };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Gemini LinkedIn search unavailable.';
    return { contacts: [], notice: message };
  }
}

type GitHubUserSummary = {
  login: string;
  name: string | null;
  company: string | null;
  bio: string | null;
  blog: string | null;
  location: string | null;
  html_url: string;
  avatar_url?: string;
  type?: string;
};

type GitHubSocialAccount = {
  provider: string;
  url: string;
};

function githubHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'Referfill-ReferralFinder',
  };
  const token = (process.env.GITHUB_TOKEN || '').trim();
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

function mentionsCompany(user: GitHubUserSummary, companyCore: string): boolean {
  const escaped = escapeRegExp(companyCore);
  if (!escaped) return false;
  const wordRe = new RegExp(`(?:^|[^\\p{L}\\p{N}])${escaped}(?:$|[^\\p{L}\\p{N}])`, 'iu');
  const combined = `${user.company || ''} ${user.bio || ''}`;
  if (!wordRe.test(combined)) return false;
  return !isFormerEmployeeMention(combined, companyCore);
}

/** Parses GitHub profile + social accounts into a ReferralContact candidate if current company employment holds. */
export function buildGitHubCandidate(params: {
  user: GitHubUserSummary;
  socialAccounts: GitHubSocialAccount[];
  company: string;
  role: string;
  fromOrgMember: boolean;
}): RawContactCandidate | null {
  const { user, socialAccounts, company, role, fromOrgMember } = params;
  if (user.type && user.type !== 'User') return null;
  const coreCompany = cleanCompanyQueryName(company);
  if (user.login.toLowerCase() === coreCompany.toLowerCase().replace(/\s+/g, '')) return null;
  if (!fromOrgMember && !mentionsCompany(user, coreCompany)) return null;
  if (isFormerEmployeeMention(`${user.company || ''} ${user.bio || ''}`, coreCompany)) return null;

  let linkedinUrl: string | null = null;
  for (const s of socialAccounts) {
    if (s.provider?.toLowerCase() === 'linkedin' || /linkedin\.com\/in\//i.test(s.url || '')) {
      linkedinUrl = normalizeLinkedInProfileUrl(s.url || '');
      if (linkedinUrl) break;
    }
  }
  if (!linkedinUrl && user.blog) {
    linkedinUrl = normalizeLinkedInProfileUrl(user.blog);
  }
  if (!linkedinUrl && user.bio) {
    const match = user.bio.match(/https?:\/\/[^\s)]*linkedin\.com\/in\/[^\s)]+/i);
    if (match?.[0]) linkedinUrl = normalizeLinkedInProfileUrl(match[0]);
  }

  const displayName = (user.name || '').trim() || user.login;
  if (displayName.length < 2) return null;

  const cleanBio = (user.bio || '').replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim();
  const headline = cleanBio
    ? cleanBio.slice(0, 140)
    : user.company
      ? `Engineer (${user.company.replace(/^@/, '')})`
      : `Member of ${company} engineering`;
  const category = classifyContactCategory(`${headline} ${user.company || ''}`, role);

  return {
    name: displayName,
    headline,
    location: (user.location || '').trim(),
    category,
    linkedinUrl,
    linkedinSearchUrl: linkedinUrl || buildContactSearchUrl(displayName, coreCompany),
    githubUrl: user.html_url,
    avatarUrl: user.avatar_url,
    source: 'github',
    verifiedProfileUrl: Boolean(linkedinUrl),
    fromOrgMember,
    matchReason: linkedinUrl
      ? `${fromOrgMember ? 'Public GitHub org member' : 'Verified GitHub profile'} at ${coreCompany} with linked LinkedIn`
      : `${fromOrgMember ? 'Public GitHub org member' : 'Lists ' + coreCompany + ' on GitHub'} · click Find on LinkedIn`,
  };
}

async function fetchJson<T>(url: string, headers: Record<string, string>, fetchImpl: typeof fetch, timeoutMs = 7000): Promise<T | null> {
  try {
    const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) {
      await res.body?.cancel();
      return null;
    }
    return await res.json() as T;
  } catch {
    return null;
  }
}

async function fetchGitHubCompanyEmployees(params: {
  company: string;
  role: string;
  fetchImpl?: typeof fetch;
}): Promise<RawContactCandidate[]> {
  const fetchImpl = params.fetchImpl || fetch;
  const headers = githubHeaders();
  const coreCompany = cleanCompanyQueryName(params.company);
  if (coreCompany.length < 2) return [];

  const orgSlug = coreCompany.toLowerCase().replace(/[^a-z0-9-]+/g, '');
  const companySearchUrl = `https://api.github.com/search/users?q=${encodeURIComponent(`"${coreCompany}" in:company type:user`)}&per_page=8`;
  const bioSearchUrl = `https://api.github.com/search/users?q=${encodeURIComponent(`"${coreCompany}" in:bio,company type:user`)}&per_page=8`;
  const orgUrl = orgSlug.length >= 2 && !coreCompany.includes(' ')
    ? `https://api.github.com/orgs/${encodeURIComponent(orgSlug)}/public_members?per_page=8`
    : '';

  const [companyPayload, bioPayload, orgMembers] = await Promise.all([
    fetchJson<{ items?: Array<{ login: string }> }>(companySearchUrl, headers, fetchImpl),
    fetchJson<{ items?: Array<{ login: string }> }>(bioSearchUrl, headers, fetchImpl),
    orgUrl ? fetchJson<Array<{ login: string }>>(orgUrl, headers, fetchImpl) : Promise.resolve(null),
  ]);

  const candidatesByLogin = new Map<string, boolean>();
  for (const m of orgMembers || []) {
    if (m.login) candidatesByLogin.set(m.login, true);
  }
  for (const item of companyPayload?.items || []) {
    if (item.login && !candidatesByLogin.has(item.login)) {
      candidatesByLogin.set(item.login, false);
    }
  }
  for (const item of bioPayload?.items || []) {
    if (item.login && !candidatesByLogin.has(item.login)) {
      candidatesByLogin.set(item.login, false);
    }
  }

  const logins = Array.from(candidatesByLogin.entries()).slice(0, 8);
  if (!logins.length) return [];

  const details = await Promise.all(
    logins.map(async ([login, fromOrgMember]) => {
      const [user, socials] = await Promise.all([
        fetchJson<GitHubUserSummary>(`https://api.github.com/users/${encodeURIComponent(login)}`, headers, fetchImpl),
        fetchJson<GitHubSocialAccount[]>(`https://api.github.com/users/${encodeURIComponent(login)}/social_accounts`, headers, fetchImpl),
      ]);
      if (!user) return null;
      return buildGitHubCandidate({
        user,
        socialAccounts: socials || [],
        company: params.company,
        role: params.role,
        fromOrgMember,
      });
    }),
  );

  return details.filter((item): item is RawContactCandidate => Boolean(item));
}

export function referralPriority(headline: string, role: string, college = '') {
  const text = ' ' + headline.toLowerCase().replace(/[^a-z0-9]+/g, ' ') + ' ';
  const school = college.trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const alumni = school.length >= 3 && text.includes(' ' + school + ' ');
  const offers = /\b(open to (giving )?referrals|happy to refer|offering referrals|dm (me )?for referrals|can refer)\b/.test(text)
    && !/\b(no|not|cannot)\b/.test(text);
  const overlap = role.toLowerCase().split(/[^a-z0-9]+/).some(word =>
    word.length > 2 && !['senior','junior','lead','staff','intern','manager'].includes(word) && text.includes(' ' + word + ' '));
  return {
    points: (offers ? 400 : 0) + (alumni ? 200 : 0) + (overlap ? 80 : 0),
    reasons: [offers && 'Offers referrals', alumni && 'College match', overlap && 'Related role'].filter(Boolean),
  };
}

function mergeAndRankContacts(candidates: RawContactCandidate[], jobLocation: string, role: string, college?: string): RawContactCandidate[] {
  const byKey = new Map<string, RawContactCandidate>();

  for (const item of candidates) {
    const key = item.linkedinUrl
      ? `li:${item.linkedinUrl.toLowerCase()}`
      : `name:${item.name.toLowerCase().replace(/[^a-z0-9]/g, '')}`;

    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, { ...item });
      continue;
    }

    // Merge richer metadata across Gemini + GitHub.
    const mergedUrl = existing.linkedinUrl || item.linkedinUrl;
    byKey.set(key, {
      ...existing,
      headline: existing.headline.length >= item.headline.length ? existing.headline : item.headline,
      location: existing.location || item.location,
      linkedinUrl: mergedUrl,
      linkedinSearchUrl: mergedUrl || existing.linkedinSearchUrl || item.linkedinSearchUrl,
      githubUrl: existing.githubUrl || item.githubUrl,
      avatarUrl: existing.avatarUrl || item.avatarUrl,
      verifiedProfileUrl: existing.verifiedProfileUrl || item.verifiedProfileUrl,
      source: existing.source === 'google_grounded' ? 'google_grounded' : item.source,
      matchReason: existing.verifiedProfileUrl ? existing.matchReason : item.matchReason,
    });
  }

  const locTokens = jobLocation.toLowerCase().split(/[^a-z]+/).filter(t => t.length >= 3);
  const scoreContact = (c: RawContactCandidate) => {
    let score = referralPriority(c.headline, role, college).points;
    if (c.verifiedProfileUrl && c.linkedinUrl) score += 100;
    if (c.source === 'google_grounded') score += 30;
    if (c.fromOrgMember) score += 15;
    if (c.category === 'PEER') score += 20;
    else if (c.category === 'MANAGER') score += 18;
    else if (c.category === 'RECRUITER') score += 16;
    const cLoc = c.location.toLowerCase();
    if (locTokens.some(t => cLoc.includes(t))) score += 12;
    return score;
  };

  return Array.from(byKey.values())
    .sort((a, b) => scoreContact(b) - scoreContact(a))
    .slice(0, 12);
}

function setCache(key: string, value: CachedCompanyDiscovery) {
  if (discoveryCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = discoveryCache.keys().next().value;
    if (oldest) discoveryCache.delete(oldest);
  }
  discoveryCache.set(key, value);
}

/** Clears the in-memory referral discovery cache (used by tests). */
export function clearReferralCache() {
  discoveryCache.clear();
}

export type ReferralFinderDeps = {
  fetchImpl?: typeof fetch;
  searchGeminiContacts?: typeof fetchGeminiGroundedLinkedInContacts;
  searchGitHubEmployees?: typeof fetchGitHubCompanyEmployees;
};

/** Discovers likely referral contacts at a company from verified search grounding and public GitHub data, plus targeted LinkedIn searches. */
export async function findReferralContacts(input: {
  college?: string;
  company: string;
  role: string;
  location?: string;
  geminiKey?: string | null;
  candidate?: CandidateContext;
  refresh?: boolean;
  deps?: ReferralFinderDeps;
}): Promise<ReferralSearchResult> {
  const company = input.company.trim();
  const role = input.role.trim() || 'Software Engineer';
  const location = (input.location || '').trim();
  const geminiKey = (input.geminiKey || '').trim();
  const searchLinks = buildLinkedInSearchLinks(company, role, location);
  const { connectNote: defaultNote, dmMessage: defaultDm } = buildPersonalizedMessages({
    company,
    role,
    category: 'PEER',
    candidate: input.candidate,
  });

  const cacheKey = `${input.college?.toLowerCase() || ''}|${cleanCompanyQueryName(company).toLowerCase()}|${role.toLowerCase()}|${location.toLowerCase()}`;
  const cached = !input.refresh ? discoveryCache.get(cacheKey) : undefined;
  let discovery: CachedCompanyDiscovery | undefined = cached && cached.expiresAt > Date.now()
    ? cached
    : undefined;

  // Upgrade cached GitHub-only results if caller now supplies a Gemini key.
  if (discovery && geminiKey && !discovery.usedGemini && !input.refresh) {
    discovery = undefined;
  }

  if (!discovery) {
    const runGemini = input.deps?.searchGeminiContacts || fetchGeminiGroundedLinkedInContacts;
    const runGitHub = input.deps?.searchGitHubEmployees || fetchGitHubCompanyEmployees;

    const [geminiRes, githubContacts] = await Promise.all([
      geminiKey
        ? runGemini({ geminiKey, company, role, location, college: input.college, fetchImpl: input.deps?.fetchImpl })
        : Promise.resolve({ contacts: [] as RawContactCandidate[], notice: undefined }),
      runGitHub({ company, role, fetchImpl: input.deps?.fetchImpl }),
    ]);

    const sourcesUsed: string[] = [];
    if (geminiRes.contacts.length) sourcesUsed.push('gemini_google_search');
    if (githubContacts.length) sourcesUsed.push('github_users');

    const ranked = mergeAndRankContacts([...geminiRes.contacts, ...githubContacts], location, role, input.college);
    let notice = geminiRes.notice;
    if (!geminiKey && !ranked.some(c => c.verifiedProfileUrl)) {
      notice = 'Showing verified GitHub engineers & direct LinkedIn searches. Add your Gemini key in Integrations for indexed Google LinkedIn profile discovery.';
    } else if (!ranked.length && !notice) {
      notice = `No public profiles matched ${company} directly right now. Use the targeted LinkedIn searches below.`;
    }

    discovery = {
      expiresAt: Date.now() + CACHE_TTL_MS,
      contacts: ranked,
      sourcesUsed,
      notice,
      usedGemini: Boolean(geminiKey && !geminiRes.notice),
    };
    if (!input.deps) setCache(cacheKey, discovery);
  }

  const contacts: ReferralContact[] = discovery.contacts.map((raw, idx) => {
    const category = raw.category || classifyContactCategory(raw.headline, role);
    const msgs = buildPersonalizedMessages({
      contactName: raw.name,
      company,
      role,
      category,
      candidate: input.candidate,
    });
    return {
      id: `${raw.source}-${idx}-${raw.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
      name: raw.name,
      headline: raw.headline,
      company,
      location: raw.location,
      category,
      linkedinUrl: raw.linkedinUrl,
      linkedinSearchUrl: raw.linkedinSearchUrl || buildContactSearchUrl(raw.name, cleanCompanyQueryName(company)),
      githubUrl: raw.githubUrl,
      avatarUrl: raw.avatarUrl,
      source: raw.source,
      verifiedProfileUrl: raw.verifiedProfileUrl,
      matchReason: [...referralPriority(raw.headline, role, input.college).reasons, raw.matchReason].join(' / '),
      connectNote: msgs.connectNote,
      dmMessage: msgs.dmMessage,
    };
  });

  return {
    company,
    role,
    location,
    contacts,
    searchLinks,
    sourcesUsed: discovery.sourcesUsed,
    notice: discovery.notice,
    defaultNote,
    defaultDm,
  };
}
