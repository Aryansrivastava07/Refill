export type RegionClass = 'INDIA' | 'GLOBAL_ELIGIBLE' | 'FOREIGN';

export type RegionInspectable = {
  location?: string | null;
  eligibility?: string | null;
  applyUrl?: string | null;
  sourceUrl?: string | null;
  attribution?: string | null;
  boardKey?: string | null;
  role?: string | null;
  title?: string | null;
  rawSourceText?: string | null;
  summary?: string | null;
  description?: string | null;
  compensation?: string | null;
};

const indiaSourceAttributions = new Set([
  'naukri',
  'indeed india',
  'internshala',
  'unstop',
  'timesjobs',
  'instahyre',
  'cutshort',
  'foundit',
  'shine',
]);

const indiaSourceHosts = [
  'naukri.com',
  'in.indeed.com',
  'internshala.com',
  'unstop.com',
  'timesjobs.com',
  'instahyre.com',
  'cutshort.io',
  'foundit.in',
  'shine.com',
];

const indiaBoardPrefixes = ['naukri', 'indeed-india', 'internshala', 'unstop', 'timesjobs', 'jobicy-india', 'greenhouse/groww', 'lever/meesho'];

const explicitExcludeIndiaRegex = /\b(?:excluding|except|outside|not\s+available\s+in|not\s+open\s+to|no)\s+india\b/i;
const foreignOnlyRegex = /\b(?:us|usa|u\.s\.|united\s+states|uk|u\.k\.|eu|europe|emea|canada|americas|latam|australia)\s+only\b|\bonly\s+(?:in\s+)?(?:the\s+)?(?:us|usa|united\s+states|uk|united\s+kingdom|canada|eu|europe|germany|australia)\b/i;

const indiaPlaceRegex = /\b(?:india|pan[\s-]?india|across\s+india|bengaluru|bangalore|mumbai|navi\s+mumbai|thane|pune|hyderabad|secunderabad|chennai|delhi|new\s+delhi|ncr|delhi[\s/-]?ncr|gurgaon|gurugram|noida|greater\s+noida|faridabad|ghaziabad|kolkata|ahmedabad|gandhinagar|jaipur|chandigarh|mohali|panchkula|kochi|cochin|thiruvananthapuram|trivandrum|indore|coimbatore|nagpur|surat|vadodara|bhubaneswar|visakhapatnam|vizag|mysuru|mysore|lucknow|bhopal|patna|guwahati|dehradun|karnataka|maharashtra|telangana|tamil\s+nadu|haryana)\b/i;
const indiaShortCodeRegex = /(?:,\s*|[-/()]\s*|\bremote\s*[-–/:]\s*)IN\b/;
const indiaCompOrTzRegex = /(?:₹|\bINR\b|\bLPA\b|\bRs\.?\s*\d|\bIST\b|\bIndian\s+Standard\s+Time\b)/i;

const foreignLocationRegex = /\b(?:united\s+states|u\.s\.a?\.?|usa|san\s+francisco|bay\s+area|new\s+york|nyc|manhattan|seattle|austin|boston|chicago|los\s+angeles|palo\s+alto|mountain\s+view|menlo\s+park|indianapolis|indiana|california|texas|ohio|michigan|colorado|virginia|illinois|massachusetts|washington\s*,?\s*d\.?c\.?|united\s+kingdom|england|london|manchester|canada|toronto|vancouver|montreal|germany|berlin|munich|hamburg|france|paris|netherlands|amsterdam|ireland|dublin|spain|madrid|barcelona|italy|poland|sweden|switzerland|zurich|singapore|dubai|uae|abu\s+dhabi|saudi|riyadh|israel|tel\s+aviv|japan|tokyo|australia|sydney|melbourne|new\s+zealand|mexico|brazil|sao\s+paulo|europe|emea|north\s+america|americas|latam|us\s+remote|remote\s*[-–]?\s*(?:us|usa|uk|eu|europe|canada|americas|emea))\b/i;
const foreignStateCodeRegex = /,\s*(?:AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|US|USA|UK|DE|FR|NL|ES|CH|AU|SG)\b/;

const globalEligibleRegex = /\b(?:worldwide|anywhere|global|international|everywhere|distributed|work\s+from\s+anywhere)\b/i;

function isIndiaHost(rawUrl?: string | null): boolean {
  if (!rawUrl) return false;
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return indiaSourceHosts.some(d => host === d || host.endsWith('.' + d));
  } catch {
    return false;
  }
}

export function isIndiaSource(job: Pick<RegionInspectable, 'attribution' | 'boardKey' | 'applyUrl' | 'sourceUrl'>): boolean {
  const attr = (job.attribution || '').trim().toLowerCase();
  if (attr && indiaSourceAttributions.has(attr)) return true;
  const board = (job.boardKey || '').trim().toLowerCase();
  if (board && indiaBoardPrefixes.some(p => board === p || board.startsWith(p + '/'))) return true;
  return isIndiaHost(job.applyUrl) || isIndiaHost(job.sourceUrl);
}

export function classifyJobRegion(job: RegionInspectable): RegionClass {
  const loc = [job.location, job.eligibility].filter(Boolean).join(' ').trim();
  const titleText = [job.role, job.title].filter(Boolean).join(' ').trim();
  const bodySnippet = [job.summary, job.rawSourceText, job.description, job.compensation].filter(Boolean).join(' ').slice(0, 1200);
  const full = `${loc} ${titleText} ${bodySnippet}`;

  if (explicitExcludeIndiaRegex.test(full) || foreignOnlyRegex.test(loc + ' ' + titleText)) {
    return 'FOREIGN';
  }

  const fromIndiaBoard = isIndiaSource(job);
  const hasForeignLoc = foreignLocationRegex.test(loc) || (!fromIndiaBoard && foreignStateCodeRegex.test(loc));

  // Recognize explicit India places/codes unless loc explicitly specifies US Indiana ("Indianapolis, IN").
  const hasUsIndiana = /\b(?:indianapolis|indiana)\b/i.test(loc);
  const hasIndiaPlace = indiaPlaceRegex.test(loc) || indiaPlaceRegex.test(titleText) || (!hasUsIndiana && indiaShortCodeRegex.test(loc));
  if (hasIndiaPlace) {
    return 'INDIA';
  }

  if (fromIndiaBoard && !hasForeignLoc) {
    return 'INDIA';
  }

  if (indiaCompOrTzRegex.test(full) && !hasForeignLoc) {
    return 'INDIA';
  }

  if (globalEligibleRegex.test(loc) && !hasForeignLoc) {
    return 'GLOBAL_ELIGIBLE';
  }

  if (hasForeignLoc) {
    return 'FOREIGN';
  }

  if (/^(?:remote|work\s*from\s*home|wfh|apac)$/i.test(loc.trim()) || /\b(?:remote\s*\(global\)|apac)\b/i.test(loc)) {
    return 'GLOBAL_ELIGIBLE';
  }

  return fromIndiaBoard ? 'INDIA' : loc ? 'FOREIGN' : 'GLOBAL_ELIGIBLE';
}

export function isExplicitForeignLocationQuery(locations: string[]): boolean {
  const foreignQueryTerms = new Set([
    'usa', 'us', 'uk', 'london', 'europe', 'germany', 'berlin', 'canada', 'toronto', 'singapore', 'dubai', 'emea',
  ]);
  return locations.some(l => foreignQueryTerms.has(l.toLowerCase()));
}

export function selectIndiaPreferredMix<T>(
  items: T[],
  getRegion: (item: T) => RegionClass,
  options: {
    limit?: number;
    targetIndiaRatio?: number;
    includeForeignFallback?: boolean;
    allowGlobalFallbackWhenEmpty?: boolean;
  } = {},
): T[] {
  const limit = Math.max(0, options.limit ?? items.length);
  const targetIndiaRatio = Math.min(1, Math.max(0.5, options.targetIndiaRatio ?? 0.9));
  const includeForeignFallback = options.includeForeignFallback ?? false;
  const allowGlobalFallbackWhenEmpty = options.allowGlobalFallbackWhenEmpty ?? true;
  if (!limit || !items.length) return [];

  const india: T[] = [];
  const global: T[] = [];
  const foreign: T[] = [];

  for (const item of items) {
    const region = getRegion(item);
    if (region === 'INDIA') india.push(item);
    else if (region === 'GLOBAL_ELIGIBLE') global.push(item);
    else foreign.push(item);
  }

  if (india.length === 0) {
    if (!allowGlobalFallbackWhenEmpty) return [];
    const fallbackPool = global.length > 0 ? global : (includeForeignFallback ? foreign : []);
    return fallbackPool.slice(0, limit);
  }

  const nonIndiaRatio = 1 - targetIndiaRatio;
  const maxGlobalInLimit = Math.floor(limit * nonIndiaRatio + 1e-9);
  const maxGlobalForAvailableIndia = nonIndiaRatio > 0
    ? Math.floor((Math.min(india.length, limit) * nonIndiaRatio) / targetIndiaRatio + 1e-9)
    : 0;
  const globalCount = Math.min(global.length, maxGlobalInLimit, maxGlobalForAvailableIndia);
  const indiaCount = Math.min(india.length, limit - globalCount);

  const selectedIndia = india.slice(0, indiaCount);
  const selectedGlobal = global.slice(0, globalCount);

  if (selectedGlobal.length === 0) return selectedIndia;

  // Interleave global items evenly (~9 India items per 1 global item) so top slices honor ~90% India throughout.
  const stride = Math.max(1, Math.floor(selectedIndia.length / selectedGlobal.length));
  const result: T[] = [];
  let gIdx = 0;
  for (let i = 0; i < selectedIndia.length; i++) {
    result.push(selectedIndia[i]);
    if (gIdx < selectedGlobal.length && (i + 1) % stride === 0) {
      result.push(selectedGlobal[gIdx++]);
    }
  }
  while (gIdx < selectedGlobal.length && result.length < limit) {
    result.push(selectedGlobal[gIdx++]);
  }
  return result;
}
