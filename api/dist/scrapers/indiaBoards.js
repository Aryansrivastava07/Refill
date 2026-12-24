import { z } from 'zod';
import { webUrl } from '../lib/gemini.js';
import { decodeBoardText, extractDivBlockByClassIfAny, parseIndexedSearchResults, parseRssItems } from './boardHelpers.js';
import { listing } from './shared.js';
const browserUserAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const challengeRegex = /\b(?:cf-browser-verification|g-recaptcha|hcaptcha|verify you are human|just a moment|attention required!\s*\|\s*cloudflare)\b/i;
const skillScanRegex = /\b(?:React(?:\.js)?|TypeScript|JavaScript|Next\.js|Node\.js|Angular|Vue(?:\.js)?|Svelte|Python|Java|Go|Golang|Rust|Ruby|Rails|PHP|Laravel|Swift|Kotlin|Flutter|React Native|Django|FastAPI|Flask|Spring(?:\s+Boot)?|Express|GraphQL|REST|HTML|CSS|Tailwind(?:\s*CSS)?|Redux|SQL|PostgreSQL|MySQL|SQLite|MongoDB|Redis|Kafka|RabbitMQ|Docker|Kubernetes|Terraform|AWS|GCP|Azure|Linux|Git|CI\/CD|Playwright|Cypress|Jest|PyTorch|TensorFlow|Figma|Excel|Salesforce)\b/gi;
const cityListRegex = /\b(?:Bengaluru|Bangalore|Mumbai|Navi Mumbai|Thane|Delhi|New Delhi|NCR|Delhi NCR|Gurgaon|Gurugram|Noida|Greater Noida|Hyderabad|Pune|Chennai|Kolkata|Ahmedabad|Jaipur|Chandigarh|Kochi|Indore|Coimbatore|Remote|India|Work from home)\b/gi;
const decodeText = decodeBoardText;
function inferWorkModeFromText(text, location = '') {
    const combined = `${location} ${text}`;
    if (/\b(?:remote|work\s*from\s*home|wfh)\b/i.test(combined))
        return 'REMOTE';
    if (/\bhybrid\b/i.test(combined))
        return 'HYBRID';
    if (/\b(?:onsite|on-site|in-office|work\s*from\s*office)\b/i.test(combined))
        return 'ONSITE';
    return 'UNKNOWN';
}
function inferLevelFromText(title, body = '') {
    const combined = `${title} ${body.slice(0, 500)}`;
    if (/\b(?:intern|internship|trainee)\b/i.test(title))
        return 'INTERN';
    if (/\b(?:fresher|0\s*[-–]\s*[12]\s*yrs?|graduate|entry[\s-]?level|new\s*grad)\b/i.test(combined))
        return 'FRESHER';
    if (/\b(?:junior|jr\.?|1\s*[-–]\s*3\s*yrs?)\b/i.test(combined))
        return 'JUNIOR';
    if (/\b(?:senior|sr\.?|staff|principal|lead|architect)\b/i.test(title))
        return 'SENIOR';
    if (/\bmid[\s-]?level\b/i.test(combined))
        return 'MID';
    return 'UNKNOWN';
}
function extractSkillsList(explicit = [], text = '') {
    const seen = new Map();
    for (const s of [...explicit, ...(text.match(skillScanRegex) || [])]) {
        const clean = s.trim();
        if (!clean)
            continue;
        const key = clean.toLowerCase();
        if (!seen.has(key))
            seen.set(key, clean);
    }
    return [...seen.values()].slice(0, 20);
}
function normalizeIndiaListing(raw) {
    const applyUrl = raw.applyUrl.trim();
    const sourceUrl = (raw.sourceUrl || applyUrl).trim();
    if (!webUrl.safeParse(applyUrl).success || !webUrl.safeParse(sourceUrl).success)
        return null;
    const company = raw.company.replace(/\s+/g, ' ').trim();
    const role = raw.role.replace(/\s+/g, ' ').trim();
    if (!company || !role || company.length < 2 || role.length < 3)
        return null;
    const location = (raw.location || 'India').replace(/\s+/g, ' ').trim() || 'India';
    const description = (raw.description || '').replace(/\s+/g, ' ').trim().slice(0, 4000);
    const workMode = inferWorkModeFromText(description, location);
    const experienceLevel = inferLevelFromText(role, `${raw.experienceText || ''} ${description}`);
    const parsed = listing.safeParse({
        company: company.slice(0, 120),
        role: role.slice(0, 140),
        applyUrl,
        sourceUrl,
        location: location.slice(0, 140),
        description,
        skills: extractSkillsList(raw.skills || [], `${role} ${description}`),
        compensation: raw.compensation ? raw.compensation.trim().slice(0, 140) : null,
        deadline: raw.deadline ?? null,
        remote: workMode === 'REMOTE',
        attribution: raw.attribution,
        workMode,
        experienceLevel,
        experienceText: raw.experienceText ? raw.experienceText.trim().slice(0, 120) : null,
    });
    return parsed.success ? parsed.data : null;
}
async function fetchTextSafe(url, extraHeaders = {}) {
    try {
        const response = await fetch(url, {
            method: 'GET',
            redirect: 'follow',
            signal: AbortSignal.timeout(9000),
            headers: {
                'User-Agent': browserUserAgent,
                'Accept-Language': 'en-IN,en;q=0.9',
                ...extraHeaders,
            },
        });
        if (!response.ok) {
            await response.body?.cancel();
            return null;
        }
        const text = await response.text();
        if (!text || challengeRegex.test(text.slice(0, 4000)))
            return null;
        return text;
    }
    catch {
        return null;
    }
}
export { parseRssItems } from './boardHelpers.js';
function splitRoleCompanyLocation(rawTitle, snippet, fallbackSource, brandSuffixRegex) {
    const cleanedTitle = rawTitle.replace(brandSuffixRegex, '').trim();
    const segments = cleanedTitle.split(/\s+[|\-–—]\s+/).map(s => s.trim()).filter(Boolean);
    let role = cleanedTitle;
    let company = '';
    let location = '';
    if (segments.length >= 3) {
        role = segments[0];
        company = segments[1];
        location = segments.slice(2).find(s => cityListRegex.test(s) || !/\byrs?\b|\byears?\b/i.test(s)) || '';
        cityListRegex.lastIndex = 0;
    }
    else if (segments.length === 2) {
        role = segments[0];
        if (cityListRegex.test(segments[1])) {
            cityListRegex.lastIndex = 0;
            location = segments[1];
        }
        else {
            cityListRegex.lastIndex = 0;
            company = segments[1];
        }
    }
    if (!company) {
        const atMatch = role.match(/\bat\s+([A-Z][A-Za-z0-9&.\- ]{1,40})$/)?.[1] ||
            snippet.match(/\b(?:at|@|company\s*:)\s*([A-Z][A-Za-z0-9&.\- ]{1,40})(?=[,.;|\n]|$)/)?.[1];
        company = (atMatch || fallbackSource).trim();
    }
    if (!location) {
        const cityMatches = snippet.match(cityListRegex) || rawTitle.match(cityListRegex) || [];
        cityListRegex.lastIndex = 0;
        location = [...new Set(cityMatches)].slice(0, 2).join(', ') || 'India';
    }
    const exp = (cleanedTitle + ' ' + snippet).match(/\b\d{1,2}\s*[-–to]+\s*\d{1,2}\+?\s*(?:years?|yrs?)\b/i)?.[0] || null;
    const comp = snippet.match(/(?:₹|INR|Rs\.?)\s*[\d.,]+(?:\s*[-–to]+\s*[\d.,]+)?\s*(?:LPA|PA|lakhs?|k)?/i)?.[0] || null;
    return { role, company, location, exp, comp };
}
async function searchIndexedListings(params) {
    const candidates = await parseIndexedSearchResults(params.query, fetchTextSafe);
    const out = [];
    for (const c of candidates) {
        try {
            const u = new URL(c.url);
            const host = u.hostname.toLowerCase();
            if (!(host === params.hostSuffix || host.endsWith('.' + params.hostSuffix)))
                continue;
            if (!params.urlPathRegex.test(u.pathname) || params.excludePathRegex.test(u.pathname))
                continue;
            const parsed = splitRoleCompanyLocation(c.title, c.snippet, params.attribution, params.brandSuffixRegex);
            const item = normalizeIndiaListing({
                company: parsed.company,
                role: parsed.role,
                applyUrl: c.url,
                sourceUrl: c.url,
                location: parsed.location,
                description: c.snippet,
                compensation: parsed.comp,
                attribution: params.attribution,
                experienceText: parsed.exp,
            });
            if (item)
                out.push(item);
        }
        catch {
            continue;
        }
    }
    return out;
}
const naukriResponseSchema = z.object({
    jobDetails: z.array(z.object({
        title: z.string(),
        companyName: z.string(),
        jdURL: z.string().optional(),
        jobDescription: z.string().optional(),
        tagsAndSkills: z.string().optional(),
        placeholders: z.array(z.object({
            type: z.string().optional(),
            label: z.string().optional(),
        })).optional(),
    })),
});
export function parseNaukriApiJson(rawJson) {
    const parsed = naukriResponseSchema.safeParse(rawJson);
    if (!parsed.success)
        return [];
    const out = [];
    for (const j of parsed.data.jobDetails) {
        const rel = (j.jdURL || '').trim();
        if (!rel)
            continue;
        const url = rel.startsWith('http') ? rel : new URL(rel.startsWith('/') ? rel : '/' + rel, 'https://www.naukri.com').href;
        const place = (type) => j.placeholders?.find(p => p.type === type)?.label?.trim() || '';
        const location = place('location') || 'India';
        const experienceText = place('experience') || null;
        const salary = place('salary');
        const compensation = salary && !/not\s+disclosed/i.test(salary) ? salary : null;
        const skills = (j.tagsAndSkills || '').split(',').map(s => s.trim()).filter(Boolean);
        const description = decodeText(j.jobDescription || '');
        const normalized = normalizeIndiaListing({
            company: j.companyName,
            role: j.title,
            applyUrl: url,
            sourceUrl: url,
            location,
            description,
            skills,
            compensation,
            attribution: 'Naukri',
            experienceText,
        });
        if (normalized)
            out.push(normalized);
    }
    return out;
}
export async function fetchNaukriJobs(keywords = 'software engineer') {
    const kw = keywords.trim() || 'software engineer';
    const apiUrl = 'https://www.naukri.com/jobapi/v3/search?noOfResults=25&urlType=search_by_keyword&searchType=adv' +
        `&keyword=${encodeURIComponent(kw)}&location=india&sort=f&pageNo=1`;
    const raw = await fetchTextSafe(apiUrl, {
        Accept: 'application/json',
        appid: '109',
        systemid: 'Naukri',
        Referer: 'https://www.naukri.com/',
    });
    if (raw) {
        try {
            const direct = parseNaukriApiJson(JSON.parse(raw));
            if (direct.length > 0)
                return direct;
        }
        catch {
            /* Non-JSON body; proceed to search-index fallback */
        }
    }
    return searchIndexedListings({
        query: `site:naukri.com/job-listings ${kw} india`,
        hostSuffix: 'naukri.com',
        urlPathRegex: /^\/job-listings-/i,
        excludePathRegex: /\/companies|\/salaries|\/reviews/i,
        attribution: 'Naukri',
        brandSuffixRegex: /\s*[-–|]\s*Naukri\.com.*$/i,
    });
}
export function parseIndeedRssXml(xml) {
    const out = [];
    for (const entry of parseRssItems(xml)) {
        const parsed = splitRoleCompanyLocation(entry.title, entry.description, entry.source || 'Employer on Indeed', /\s*[-–|]\s*Indeed\.com.*$/i);
        const normalized = normalizeIndiaListing({
            company: entry.source || parsed.company,
            role: parsed.role,
            applyUrl: entry.link,
            sourceUrl: entry.link,
            location: parsed.location,
            description: entry.description,
            compensation: parsed.comp,
            attribution: 'Indeed India',
            experienceText: parsed.exp,
        });
        if (normalized)
            out.push(normalized);
    }
    return out;
}
export async function fetchIndeedIndiaJobs(keywords = 'software engineer') {
    const kw = keywords.trim() || 'software engineer';
    const rssUrl = `https://in.indeed.com/rss?q=${encodeURIComponent(kw)}&l=India&sort=date&fromage=7`;
    const xml = await fetchTextSafe(rssUrl, { Accept: 'application/rss+xml, application/xml, text/xml' });
    if (xml && /<item\b/i.test(xml)) {
        const parsed = parseIndeedRssXml(xml);
        if (parsed.length > 0)
            return parsed;
    }
    return searchIndexedListings({
        query: `site:in.indeed.com/viewjob OR site:in.indeed.com/jobs ${kw}`,
        hostSuffix: 'indeed.com',
        urlPathRegex: /^\/(?:viewjob|rc\/clk|company\/[^/]+\/jobs)/i,
        excludePathRegex: /\/cmp\/|\/salaries|\/career-advice/i,
        attribution: 'Indeed India',
        brandSuffixRegex: /\s*[-–|]\s*Indeed(?:\.com|\.co\.in)?.*$/i,
    });
}
const unstopResponseSchema = z.object({
    data: z.object({
        data: z.array(z.object({
            title: z.string(),
            seo_url: z.string().optional(),
            public_url: z.string().optional(),
            end_date: z.string().nullish(),
            organisation: z.object({ name: z.string().optional() }).nullish(),
            filters: z.array(z.object({ name: z.string().optional() })).optional(),
            jobDetail: z.object({
                locations: z.union([z.array(z.string()), z.string()]).nullish(),
                salary: z.union([z.string(), z.number()]).nullish(),
                min_salary: z.number().nullish(),
                max_salary: z.number().nullish(),
                currency: z.string().nullish(),
                workplace_type: z.string().nullish(),
                min_experience: z.number().nullish(),
                max_experience: z.number().nullish(),
            }).nullish(),
        })),
    }),
});
export function parseUnstopJson(rawJson) {
    const parsed = unstopResponseSchema.safeParse(rawJson);
    if (!parsed.success)
        return [];
    const out = [];
    for (const j of parsed.data.data.data) {
        const rawUrl = (j.seo_url || j.public_url || '').trim();
        if (!rawUrl)
            continue;
        const url = rawUrl.startsWith('http') ? rawUrl : new URL(rawUrl.startsWith('/') ? rawUrl : '/' + rawUrl, 'https://unstop.com').href;
        const jd = j.jobDetail;
        const locList = Array.isArray(jd?.locations) ? jd.locations.join(', ') : (jd?.locations || '');
        const workplace = jd?.workplace_type ? ` (${jd.workplace_type})` : '';
        const location = (locList || 'India') + workplace;
        let compensation = null;
        if (jd?.min_salary && jd?.max_salary) {
            compensation = `${jd.currency || 'INR'} ${jd.min_salary}–${jd.max_salary}`;
        }
        else if (jd?.salary) {
            compensation = String(jd.salary);
        }
        const experienceText = jd?.min_experience != null && jd?.max_experience != null
            ? `${jd.min_experience}–${jd.max_experience} yrs`
            : jd?.min_experience != null
                ? `${jd.min_experience}+ yrs`
                : null;
        const deadline = j.end_date && !Number.isNaN(Date.parse(j.end_date)) ? new Date(j.end_date) : null;
        if (deadline && deadline.getTime() < Date.now())
            continue;
        const skills = (j.filters || []).map(f => f.name || '').filter(Boolean);
        const normalized = normalizeIndiaListing({
            company: j.organisation?.name || 'Employer on Unstop',
            role: j.title,
            applyUrl: url,
            sourceUrl: url,
            location,
            description: [j.title, location, experienceText, compensation, skills.join(', ')].filter(Boolean).join(' · '),
            skills,
            compensation,
            deadline,
            attribution: 'Unstop',
            experienceText,
        });
        if (normalized)
            out.push(normalized);
    }
    return out;
}
export async function fetchUnstopJobs(keywords = '') {
    const cleanKw = keywords.trim();
    const opportunities = /\bintern/i.test(cleanKw) ? ['internships', 'jobs'] : ['jobs', 'internships'];
    const all = [];
    for (const opp of opportunities) {
        const url = new URL('https://unstop.com/api/public/opportunity/search-result');
        url.searchParams.set('opportunity', opp);
        url.searchParams.set('per_page', '20');
        url.searchParams.set('page', '1');
        url.searchParams.set('oppstatus', 'open');
        if (cleanKw)
            url.searchParams.set('searchTerm', cleanKw);
        const raw = await fetchTextSafe(url.toString(), { Accept: 'application/json' });
        if (!raw)
            continue;
        try {
            all.push(...parseUnstopJson(JSON.parse(raw)));
        }
        catch {
            /* Ignore malformed JSON */
        }
    }
    return all;
}
export function parseInternshalaHtml(html) {
    const out = [];
    const blocks = html.split(/<div\b[^>]*class\s*=\s*["'][^"']*\bindividual_internship\b/i).slice(1);
    for (const block of blocks.slice(0, 35)) {
        const hrefMatch = block.match(/\bdata-href\s*=\s*["']([^"']+)["']/i)?.[1] ||
            block.match(/<a\b[^>]*class\s*=\s*["'][^"']*\bjob-title-href\b[^"']*["'][^>]*href\s*=\s*["']([^"']+)["']/i)?.[1] ||
            block.match(/<a\b[^>]*href\s*=\s*["'](\/(?:job|internship)\/detail\/[^"']+)["']/i)?.[1];
        if (!hrefMatch)
            continue;
        const url = hrefMatch.startsWith('http') ? hrefMatch : new URL(hrefMatch, 'https://internshala.com').href;
        const titleHtml = block.match(/<a\b[^>]*class\s*=\s*["'][^"']*\bjob-title-href\b[^"']*["'][^>]*>([\s\S]*?)<\/a>/i)?.[1] ||
            block.match(/<h3\b[^>]*class\s*=\s*["'][^"']*\bjob-internship-name\b[^"']*["'][^>]*>([\s\S]*?)<\/h3>/i)?.[1] || '';
        const companyHtml = block.match(/<p\b[^>]*class\s*=\s*["'][^"']*\bcompany-name\b[^"']*["'][^>]*>([\s\S]*?)<\/p>/i)?.[1] ||
            block.match(/class\s*=\s*["'][^"']*\bcompany_name\b[^"']*["'][^>]*>([\s\S]*?)<\/(?:a|div|p)>/i)?.[1] || '';
        const locBlock = extractDivBlockByClassIfAny(block, /<div\b[^>]*class\s*=\s*["'][^"']*\blocations\b[^"']*["'][^>]*>/i) ||
            block.match(/<a\b[^>]*class\s*=\s*["'][^"']*\blocation_link\b[^"']*["'][^>]*>([\s\S]*?)<\/a>/i)?.[1] || '';
        const payHtml = block.match(/<span\b[^>]*class\s*=\s*["'][^"']*\bstipend\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i)?.[1] ||
            block.match(/<div\b[^>]*class\s*=\s*["'][^"']*\bsalary\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i)?.[1] || '';
        const expHtml = block.match(/<div\b[^>]*class\s*=\s*["'][^"']*\bitem_body\b[^"']*["'][^>]*>([\s\S]*?\d+\s*[-–]?\s*\d*\s*years?[\s\S]*?)<\/div>/i)?.[1] || '';
        const role = decodeText(titleHtml);
        const company = decodeText(companyHtml);
        const location = decodeText(locBlock) || 'India';
        const compensation = decodeText(payHtml) || null;
        const experienceText = decodeText(expHtml) || null;
        const normalized = normalizeIndiaListing({
            company,
            role,
            applyUrl: url,
            sourceUrl: url,
            location,
            description: [role, company, location, experienceText, compensation].filter(Boolean).join(' · '),
            compensation,
            attribution: 'Internshala',
            experienceText,
        });
        if (normalized)
            out.push(normalized);
    }
    return out;
}
export async function fetchInternshalaJobs(keywords = '') {
    const cleanKw = keywords.trim();
    const slug = cleanKw.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const urls = /\bintern/i.test(cleanKw)
        ? [
            ...(slug ? [`https://internshala.com/internships/keywords-${slug}/`] : []),
            'https://internshala.com/internships/',
            'https://internshala.com/jobs/',
        ]
        : [
            ...(slug ? [`https://internshala.com/jobs/keywords-${slug}/`] : []),
            'https://internshala.com/jobs/',
            'https://internshala.com/internships/',
        ];
    const out = [];
    for (const target of urls.slice(0, 2)) {
        const html = await fetchTextSafe(target);
        if (!html)
            continue;
        const parsed = parseInternshalaHtml(html);
        out.push(...parsed);
        if (out.length >= 25)
            break;
    }
    return out;
}
export function parseTimesJobsHtml(html) {
    const out = [];
    const blocks = html.split(/<li\b[^>]*class\s*=\s*["'][^"']*\bjob-bx\b/i).slice(1);
    for (const block of blocks.slice(0, 30)) {
        const titleMatch = block.match(/<h2\b[^>]*>\s*<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i);
        if (!titleMatch)
            continue;
        const rawHref = titleMatch[1].trim();
        const url = rawHref.startsWith('http') ? rawHref : new URL(rawHref, 'https://www.timesjobs.com').href;
        const role = decodeText(titleMatch[2]);
        const companyHtml = block.match(/<h3\b[^>]*class\s*=\s*["'][^"']*\bjoblist-comp-name\b[^"']*["'][^>]*>([\s\S]*?)<\/h3>/i)?.[1] || '';
        const expHtml = block.match(/\btravel_bag|\bcard_travel[\s\S]*?<\/i>([\s\S]*?)<\/li>/i)?.[1] ||
            block.match(/(\d{1,2}\s*-\s*\d{1,2}\s*yrs?)/i)?.[1] || '';
        const locHtml = block.match(/location_on[\s\S]*?<span[^>]*>([\s\S]*?)<\/span>/i)?.[1] ||
            block.match(/<span\b[^>]*title\s*=\s*["']([^"']+)["'][^>]*>[\s\S]*?<\/span>/i)?.[1] || '';
        const skillsHtml = block.match(/<span\b[^>]*class\s*=\s*["'][^"']*\bsrpholder\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i)?.[1] || '';
        const descHtml = block.match(/<ul\b[^>]*class\s*=\s*["'][^"']*\blist-job-dtl\b[^"']*["'][^>]*>([\s\S]*?)<\/ul>/i)?.[1] || '';
        const company = decodeText(companyHtml).replace(/\s*\(More Jobs\)\s*$/i, '').trim();
        const skills = decodeText(skillsHtml).split(',').map(s => s.trim()).filter(Boolean);
        const normalized = normalizeIndiaListing({
            company,
            role,
            applyUrl: url,
            sourceUrl: url,
            location: decodeText(locHtml) || 'India',
            description: decodeText(descHtml),
            skills,
            attribution: 'TimesJobs',
            experienceText: decodeText(expHtml) || null,
        });
        if (normalized)
            out.push(normalized);
    }
    return out;
}
export async function fetchTimesJobs(keywords = 'software engineer') {
    const kw = keywords.trim() || 'software engineer';
    const url = 'https://www.timesjobs.com/candidate/job-search.html?searchType=personalizedSearch&from=submit' +
        `&txtKeywords=${encodeURIComponent(kw)}&txtLocation=India&sequence=1&startPage=1`;
    const html = await fetchTextSafe(url);
    return html ? parseTimesJobsHtml(html) : [];
}
const defaultCrawlKeywords = ['software engineer', 'react developer', 'backend developer', 'data analyst'];
export function createNaukriBoard(queries = defaultCrawlKeywords) {
    return {
        key: 'naukri',
        source: 'MANUAL',
        complete: false,
        async load() {
            const results = await Promise.allSettled(queries.slice(0, 4).map(q => fetchNaukriJobs(q)));
            return results.flatMap(r => (r.status === 'fulfilled' ? r.value : []));
        },
    };
}
export function createIndeedIndiaBoard(queries = defaultCrawlKeywords) {
    return {
        key: 'indeed-india',
        source: 'MANUAL',
        complete: false,
        async load() {
            const results = await Promise.allSettled(queries.slice(0, 4).map(q => fetchIndeedIndiaJobs(q)));
            return results.flatMap(r => (r.status === 'fulfilled' ? r.value : []));
        },
    };
}
export const unstopBoard = {
    key: 'unstop',
    source: 'MANUAL',
    complete: false,
    async load() {
        return fetchUnstopJobs('');
    },
};
export const internshalaBoard = {
    key: 'internshala',
    source: 'MANUAL',
    complete: false,
    async load() {
        return fetchInternshalaJobs('');
    },
};
export function createTimesJobsBoard(queries = ['software developer', 'backend engineer']) {
    return {
        key: 'timesjobs',
        source: 'MANUAL',
        complete: false,
        async load() {
            const results = await Promise.allSettled(queries.slice(0, 2).map(q => fetchTimesJobs(q)));
            return results.flatMap(r => (r.status === 'fulfilled' ? r.value : []));
        },
    };
}
