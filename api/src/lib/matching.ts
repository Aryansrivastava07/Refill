import { classifyJobRegion, isExplicitForeignLocationQuery } from './indiaPreference.js';

type Opening = {
  role: string;
  skills: string[];
  rawSourceText?: string | null;
  summary?: string | null;
  experienceLevel: string;
  experienceText?: string | null;
  workMode?: string;
  location?: string;
  isIndiaEligible?: boolean;
  minYearsExp?: number | null;
  maxYearsExp?: number | null;
  eligibility?: string | null;
};

type Candidate = {
  skills: string[];
  targetRoles: string[];
  experienceLevel: string;
  yearsOfExperience: number | null;
  workModes?: string[];
  location?: string;
  onsiteCities?: string[];
  allowStretch?: boolean;
  allowAdjacentRoles?: boolean;
  rawResumeText?: string;
  projects?: string[];
};

const weights = { skills: 50, role: 30, experience: 20 } as const;

const aliases: Record<string, string> = {
  reactjs: 'react',
  nodejs: 'node',
  nextjs: 'next',
  vuejs: 'vue',
  postgres: 'postgresql',
  js: 'javascript',
  ts: 'typescript',
  k8s: 'kubernetes',
  golang: 'go',
  tailwind: 'tailwindcss',
  'tailwind css': 'tailwindcss',
};

const adjacentSkills: Record<string, string[]> = {
  react: ['next', 'react native', 'redux'],
  next: ['react', 'typescript'],
  typescript: ['javascript'],
  javascript: ['typescript'],
  node: ['express', 'typescript'],
  express: ['node'],
  postgresql: ['sql', 'mysql', 'sqlite'],
  mysql: ['sql', 'postgresql'],
  sql: ['postgresql', 'mysql', 'sqlite'],
  tailwindcss: ['css', 'html'],
  css: ['tailwindcss', 'html'],
  python: ['django', 'fastapi', 'flask'],
  django: ['python'],
  fastapi: ['python'],
  flask: ['python'],
  docker: ['kubernetes'],
  kubernetes: ['docker'],
  aws: ['gcp', 'azure'],
  gcp: ['aws', 'azure'],
  azure: ['aws', 'gcp'],
};

const skillScanRegex = /\b(?:React(?:\.js)?|TypeScript|JavaScript|Next\.js|Node\.js|Angular|Vue(?:\.js)?|Svelte|Python|Java|Go|Golang|Rust|Ruby|Rails|PHP|Laravel|Swift|Kotlin|Flutter|React Native|Django|FastAPI|Flask|Spring(?:\s+Boot)?|Express|GraphQL|REST|HTML|CSS|Tailwind(?:\s*CSS)?|Redux|SQL|PostgreSQL|MySQL|SQLite|MongoDB|Redis|Kafka|RabbitMQ|Docker|Kubernetes|Terraform|AWS|GCP|Azure|Linux|Git|CI\/CD|Playwright|Cypress|Jest|PyTorch|TensorFlow|Figma|Excel|Salesforce|UI\/UX|Design systems|Accessibility|Testing|APIs)\b/gi;

export function skillKey(value: string) {
  const key = value.trim().toLowerCase().replace(/\.(?=js$)/, '');
  return aliases[key] ?? key;
}

export function mergeCandidateSkill(existingSkills: string[], newSkill: string): { skills: string[]; added: boolean } {
  const cleaned = newSkill.trim();
  if (!cleaned) return { skills: existingSkills, added: false };
  const target = skillKey(cleaned);
  if (existingSkills.some(s => skillKey(s) === target)) {
    return { skills: existingSkills, added: false };
  }
  return { skills: [...existingSkills, cleaned], added: true };
}

const genericRoleWords = new Set(['engineer', 'manager', 'specialist', 'analyst', 'designer', 'lead', 'of', 'and', 'the', 'for', 'with']);

// Families group equivalent job titles. Only explicit neighboring families may be a stretch.
const roleFamilies = [
  ['frontend', /\b(?:front[ -]?end|ui (?:developer|engineer)|(?:react(?:\.js)?|angular|vue) (?:developer|engineer))\b/i],
  ['backend', /\b(?:back[ -]?end|api (?:developer|engineer))\b/i],
  ['fullstack', /\bfull[ -]?stack\b/i],
] as const;

function family(title: string) {
  return roleFamilies.find(([, pattern]) => pattern.test(title))?.[0];
}

function roleWords(value: string) {
  return new Set(
    value
      .toLowerCase()
      .replace(/\b(front|back|full)[ -](end|stack)\b/g, '$1$2')
      .replace(/\bdevelopers?\b/g, 'engineer')
      .replace(/\b(?:senior|sr|junior|jr|mid[- ]level|entry[- ]level|staff|principal|associate|i{1,3}|iv|[1-4])\b/g, '')
      .split(/[^a-z0-9+#]+/)
      .filter(Boolean),
  );
}

function roleFit(target: string, title: string, context: string, allowAdjacent: boolean) {
  const desired = family(target);
  const actual = family(title);
  const discipline = (value: string) => value.toLowerCase().match(/\b(manager|designer|architect|analyst|recruiter|sales|instructor)\b/)?.[0];
  if (discipline(target) !== discipline(title)) return 0;
  if (desired && actual) {
    if (desired === actual) return weights.role;
    return allowAdjacent && (desired === 'fullstack' || actual === 'fullstack') ? 15 : 0;
  }
  const wanted = roleWords(target);
  const words = roleWords(title);
  if (!wanted.size || !words.size) return 0;
  if ([...wanted].every(w => words.has(w)) && wanted.size === words.size) return weights.role;
  if (desired && !actual && /^(?:software |web |application )?(?:developer|engineer)$/i.test(title.trim())) {
    return family(context) === desired ? 20 : 0;
  }
  const specific = [...wanted].filter(w => !genericRoleWords.has(w));
  if (!specific.length || !specific.every(w => words.has(w))) return 0;
  return Math.round(weights.role * wanted.size / new Set([...wanted, ...words]).size);
}

const levelOrder: Record<string, number> = {
  INTERN: 0,
  FRESHER: 1,
  JUNIOR: 2,
  MID: 3,
  SENIOR: 4,
  STAFF: 5,
};

function cleanDescription(raw: string | null | undefined) {
  return (raw || '')
    .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/<\/?[a-z][^>]*>/gi, ' ')
    .replace(/&(?:nbsp|#160);/gi, ' ').replace(/&amp;/gi, '&')
    .replace(/&(?:ndash|mdash);/gi, '–')
    .replace(/\s+/g, ' ').trim();
}

// A preferred qualification and a duration such as "3-year contract" are not eligibility bounds.
export function experienceBounds(job: Opening) {
  const parse = (text: string, dedicated: boolean) => {
    for (const line of text.split(/[\n;!?]|(?<!\d)\.\s+/)) {
      if (/\b(?:preferred|nice[- ]to[- ]have|bonus|ideally)\b/i.test(line)) continue;
      const m = line.match(/\b(?:(up to|at most|maximum(?: of)?|no more than|at least|minimum(?: of)?)\s+)?(\d+(?:\.\d+)?)(?:\s*(?:[-\u2013\u2014]|to)\s*(\d+(?:\.\d+)?))?(\+)?\s*(?:years?|yrs?)\b/i);
      if (!m || (!dedicated && !/experience|\bexp\b|\brequir(?:e[ds]?|ing)\b/i.test(line))) continue;
      const n = Number(m[2]);
      if (/^(up to|at most|maximum|no more)/i.test(m[1] || '')) return { min: null, max: n };
      return { min: n, max: m[3] ? Number(m[3]) : null };
    }
    return null;
  };
  if (job.minYearsExp != null || job.maxYearsExp != null) {
    return { min: job.minYearsExp ?? null, max: job.maxYearsExp ?? null };
  }
  return parse(job.experienceText || '', true)
    ?? parse(job.role, true)
    ?? parse([job.eligibility, job.rawSourceText || job.summary].filter(Boolean).join('\n')
      .replace(/&(?:ndash|mdash);/gi, '-').replace(/<\/?(?:p|div|br|li)\b[^>]*>/gi, '\n'), false)
    ?? { min: null, max: null };
}

export function rank(job: Opening, profile: Candidate | null) {
  if (!profile) {
    return {
      matchScore: 0,
      matchReason: 'Add your resume and target roles in Profile & Resume to score matches.',
    };
  }

  const description = cleanDescription(job.rawSourceText || job.summary || '');
  const best = profile.targetRoles.map(target => ({
    target, points: roleFit(target, job.role, description, profile.allowAdjacentRoles === true),
  })).sort((a, b) => b.points - a.points)[0];
  const rolePoints = best?.points ?? 0;
  const reject = (reason: string) => ({ matchScore: 0, matchReason: reason });
  if (best && !rolePoints) return reject('Outside target roles: ' + job.role);

  if (job.workMode === 'REMOTE' && !isExplicitForeignLocationQuery([profile.location || '']) &&
      (job.isIndiaEligible === false || classifyJobRegion(job) === 'FOREIGN')) {
    return reject('Remote location outside the accepted region.');
  }
  const modes = (profile.workModes || []).filter(mode => mode !== 'UNKNOWN');
  if (modes.length && !modes.includes(job.workMode || 'UNKNOWN')) {
    return reject('Work mode: ' + (job.workMode || 'Unspecified') + '. Accepted: ' + modes.join(', '));
  }
  if (profile.onsiteCities?.length && job.workMode !== 'REMOTE') {
    const normalize = (s: string) => ' ' + s.toLowerCase().replace(/\bbangalore\b/g, 'bengaluru')
      .replace(/\bgurgaon\b/g, 'gurugram').replace(/[^\p{L}\p{N}]+/gu, ' ').trim() + ' ';
    if (!profile.onsiteCities.some(city => normalize(job.location || '').includes(normalize(city)))) {
      return reject('Location outside accepted onsite or hybrid cities: ' + (job.location || 'Unspecified'));
    }
  }

  const bounds = experienceBounds(job);
  const years = profile.yearsOfExperience;
  const gap = bounds.min != null && years != null ? bounds.min - years : 0;
  if (gap > (profile.allowStretch === false ? 0 : 1)) {
    return reject('Requires ' + bounds.min + ' years. You have ' + years + '.');
  }
  if (years != null && bounds.max != null && years > bounds.max + 2) {
    return reject('Maximum ' + bounds.max + ' years. You have ' + years + '.');
  }

  const listed = new Map(job.skills.filter(s => s.trim()).map(s => [skillKey(s), s.trim()]));
  if (!listed.size) {
    const known = description.match(skillScanRegex) || [];
    for (const skill of known) listed.set(skillKey(skill), skill);
  }

  // Gather candidate skills from explicit profile.skills plus skills evidenced in resume/projects
  const have = new Set(profile.skills.map(skillKey));
  const candidateEvidence = cleanDescription([profile.rawResumeText, ...(profile.projects || [])].filter(Boolean).join(' '));
  if (candidateEvidence) {
    for (const s of candidateEvidence.match(skillScanRegex) || []) have.add(skillKey(s));
  }

  const matched: string[] = [];
  const adjacent: string[] = [];
  const missing: string[] = [];
  let skillScoreCredits = 0;
  let skillWeight = 0;
  const clauses = (job.rawSourceText || job.summary || '').split(/[\n;!?]|(?:\.\s+)/);
  const optional = new Set<string>();
  const requiredSkills = new Set<string>();
  for (const clause of clauses) {
    const group = /\b(?:preferred|nice[- ]to[- ]have|bonus|desirable)\b/i.test(clause) ? optional : requiredSkills;
    for (const name of clause.match(skillScanRegex) || []) group.add(skillKey(name));
  }

  for (const [key, name] of listed) {
    const weight = optional.has(key) && !requiredSkills.has(key) ? 0.3 : 1;
    skillWeight += weight;
    if (have.has(key)) {
      matched.push(name);
      skillScoreCredits += weight;
    } else if (adjacentSkills[key]?.some(adj => have.has(adj))) {
      adjacent.push(name);
      skillScoreCredits += 0.5 * weight;
    } else {
      missing.push(name);
    }
  }

  const skillPoints = listed.size ? Math.round((weights.skills * skillScoreCredits) / skillWeight) : 0;

  const titleLevel = job.role.match(/\b(senior|sr|junior|jr|intern|fresher|mid[- ]level)\b/i)?.[0].toLowerCase();
  const levels: Record<string, string> = {
    senior: 'SENIOR',
    sr: 'SENIOR',
    junior: 'JUNIOR',
    jr: 'JUNIOR',
    intern: 'INTERN',
    fresher: 'FRESHER',
    'mid-level': 'MID',
    'mid level': 'MID',
  };
  const level = job.experienceLevel && job.experienceLevel !== 'UNKNOWN' ? job.experienceLevel : levels[titleLevel || ''];

  let expPoints = 0;
  let experience = 'Employer did not specify experience.';
  if (bounds.min != null || bounds.max != null) {
    const range = bounds.min == null ? 'up to ' + bounds.max : bounds.max == null ? bounds.min + '+' : bounds.min + '-' + bounds.max;
    experience = 'Listing: ' + range + ' years. Profile: ' + (years ?? 'unspecified') + '.';
    expPoints = years == null ? 5 : gap > 0 ? 10 : bounds.max != null && years > bounds.max ? 14 : weights.experience;
    if (gap > 0) experience = 'Stretch role: Requires ' + bounds.min + ' years. You have ' + years + '.';
  } else if (level) {
    const candRank = levelOrder[profile.experienceLevel];
    const jobRank = levelOrder[level];
    if (candRank !== undefined && jobRank !== undefined) {
      const diff = Math.abs(candRank - jobRank);
      expPoints = diff === 0 ? weights.experience : diff === 1 ? 10 : 0;
    }
    experience = `Listing: ${level.toLowerCase()}. Profile: ${profile.experienceLevel?.toLowerCase() || 'unspecified'}.`;
  } else if (skillPoints > 0 || rolePoints > 0) {
    expPoints = 10;
  }

  const total = skillPoints + rolePoints + expPoints;

  const skillSummary = listed.size
    ? `Matched ${matched.length}/${listed.size}: ${matched.join(', ') || 'none'}.${adjacent.length ? ' Related: ' + adjacent.join(', ') + '.' : ''}${missing.length ? ' Missing: ' + missing.join(', ') + '.' : ''}`
    : 'No listed skills identified.';

  const reasons = [
    `Skills ${skillPoints}/${weights.skills}. ${skillSummary}`,
    `Role ${rolePoints}/${weights.role}. ${rolePoints ? best.target + ' compared with ' + job.role : 'No matching target role for ' + job.role}.`,
    `Experience ${expPoints}/${weights.experience}. ${experience}`,

  ];

  return { matchScore: Math.max(0, Math.min(100, total)), matchReason: reasons.join('\n') };
}
