type Opening = {
  role: string;
  skills: string[];
  rawSourceText?: string | null;
  summary?: string | null;
  experienceLevel: string;
  experienceText?: string | null;
  workMode?: string;
};

type Candidate = {
  skills: string[];
  targetRoles: string[];
  experienceLevel: string;
  yearsOfExperience: number | null;
  workModes?: string[];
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

const roleSynonyms: Record<string, string[]> = {
  ui: ['frontend', 'design', 'creative'],
  frontend: ['ui', 'web'],
  web: ['frontend', 'fullstack'],
  fullstack: ['frontend', 'backend'],
  backend: ['platform', 'api', 'systems'],
  software: ['application', 'web'],
  creative: ['frontend', 'ui'],
};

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

function roleFit(target: string, title: string, contextText = '') {
  const desired = roleWords(target);
  const actual = roleWords(title);
  if (!desired.size || !actual.size) return 0;

  const exactOverlap = [...desired].filter(word => actual.has(word));
  if (exactOverlap.length === desired.size && desired.size === actual.size) return weights.role;

  const specificDesired = [...desired].filter(w => !genericRoleWords.has(w));
  const specificActual = [...actual].filter(w => !genericRoleWords.has(w));

  let matchedUnits = 0;
  let hasSpecificMatch = false;

  for (const word of desired) {
    if (actual.has(word)) {
      matchedUnits += 1;
      if (!genericRoleWords.has(word)) hasSpecificMatch = true;
    } else if (roleSynonyms[word]?.some(syn => actual.has(syn))) {
      matchedUnits += 0.75;
      hasSpecificMatch = true;
    }
  }

  // Generic titles (e.g. "Software Engineer") can match specialty targets if job summary/text explicitly states that domain.
  if (!hasSpecificMatch && specificDesired.length && !specificActual.length && contextText) {
    const contextWords = roleWords(contextText);
    const contextSpecific = specificDesired.filter(w => contextWords.has(w));
    if (contextSpecific.length > 0 && exactOverlap.length > 0) {
      return Math.round(weights.role * 0.6);
    }
  }

  if (!hasSpecificMatch) return 0;
  const unionSize = new Set([...desired, ...actual]).size;
  return Math.min(weights.role, Math.round((weights.role * matchedUnits) / unionSize));
}

const levelOrder: Record<string, number> = {
  INTERN: 0,
  FRESHER: 1,
  JUNIOR: 2,
  MID: 3,
  SENIOR: 4,
};

function cleanDescription(raw: string | null | undefined) {
  return (raw || '')
    .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/<\/?[a-z][^>]*>/gi, ' ')
    .replace(/&(?:nbsp|#160);/gi, ' ').replace(/&amp;/gi, '&')
    .replace(/&(?:ndash|mdash);/gi, '–')
    .replace(/\s+/g, ' ').trim();
}

export function rank(job: Opening, profile: Candidate | null) {
  if (!profile) {
    return {
      matchScore: 0,
      matchReason: 'Add your resume and target roles in Profile & Resume to score matches.',
    };
  }

  const description = cleanDescription(job.rawSourceText || job.summary || '');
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

  for (const [key, name] of listed) {
    if (have.has(key)) {
      matched.push(name);
      skillScoreCredits += 1;
    } else if (adjacentSkills[key]?.some(adj => have.has(adj))) {
      adjacent.push(name);
      skillScoreCredits += 0.5;
    } else {
      missing.push(name);
    }
  }

  let skillPoints = listed.size ? Math.round((weights.skills * skillScoreCredits) / listed.size) : 0;

  const contextSnippet = cleanDescription(job.summary || job.rawSourceText?.slice(0, 400) || '');
  const best = (profile.targetRoles || [])
    .map(target => ({ target, points: roleFit(target, job.role, contextSnippet) }))
    .sort((a, b) => b.points - a.points)[0];
  const rolePoints = best?.points || 0;

  // Prevent 1-2 generic tool keywords from inflating skill points when the role itself doesn't match
  if (listed.size === 1 && rolePoints === 0) {
    skillPoints = Math.min(skillPoints, 20);
  }

  const range = /(\d{1,2})(?:\s*(?:[-–—]|to)\s*(\d{1,2}))?\+?\s*(?:years?|yrs?)\b/i;
  const required =
    job.experienceText?.match(range) ||
    description.match(/(\d{1,2})(?:\s*(?:[-–—]|to)\s*(\d{1,2}))?\+?\s*(?:years?|yrs?)\b(?:\s+of)?\s+(?:(?:relevant|professional|industry|work|software|development|engineering)\s+){0,3}experience/i);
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
  if (required) {
    const years = profile.yearsOfExperience;
    const prefix = required.input?.slice(0, required.index).match(/(?:up to|at most|no more than|maximum of)\s*$/i)?.[0] || '';
    const minimum = prefix ? 0 : Number(required[1]);
    const maximum = prefix ? Number(required[1]) : required[2] ? Number(required[2]) : Infinity;
    if (years == null) {
      expPoints = 5;
      experience = `Listing: ${prefix}${required[0]}. Profile: years unspecified.`;
    } else if (years >= minimum && years <= maximum) {
      expPoints = weights.experience;
      experience = `Listing: ${prefix}${required[0]}. Profile: ${years} years (in range).`;
    } else if (years > maximum) {
      expPoints = years <= maximum + 2 ? 14 : 8;
      experience = `Listing: ${prefix}${required[0]}. Profile: ${years} years (above range).`;
    } else if (years >= minimum - 1) {
      expPoints = 10;
      experience = `Listing: ${prefix}${required[0]}. Profile: ${years} years (slightly below range).`;
    } else {
      expPoints = 0;
      experience = `Listing: ${prefix}${required[0]}. Profile: ${years} years (below range).`;
    }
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

  let total = skillPoints + rolePoints + expPoints;
  const notes: string[] = [];

  // Work mode alignment check
  const preferredModes = (profile.workModes || []).filter(m => m && m !== 'UNKNOWN');
  if (preferredModes.length && job.workMode && job.workMode !== 'UNKNOWN' && !preferredModes.includes(job.workMode)) {
    total = Math.max(0, total - 15);
    notes.push(`Work mode mismatch (-15): Listing is ${job.workMode.toLowerCase()}, preferred ${preferredModes.map(m => m.toLowerCase()).join('/')}.`);
  }

  // Relevance gate: an unrelated role cannot pass into Queue/Leads purely on years of experience + partial skills
  const directCoverage = listed.size ? matched.length / listed.size : 0;
  if ((profile.targetRoles || []).length > 0 && rolePoints === 0) {
    const strongTechOverlap = matched.length >= 4 && directCoverage >= 0.75;
    if (!strongTechOverlap && total > 42) {
      total = 42;
      notes.push(`Relevance cap: "${job.role}" does not align with target roles (${profile.targetRoles.join(', ')}).`);
    }
  } else if (listed.size === 0 && rolePoints === 0 && total > 20) {
    total = 20;
    notes.push('Limited skill and role overlap.');
  }

  const skillSummary = listed.size
    ? `Matched ${matched.length}/${listed.size}: ${matched.join(', ') || 'none'}.${adjacent.length ? ' Related: ' + adjacent.join(', ') + '.' : ''}${missing.length ? ' Missing: ' + missing.join(', ') + '.' : ''}`
    : 'No listed skills identified.';

  const reasons = [
    `Skills ${skillPoints}/${weights.skills}. ${skillSummary}`,
    `Role ${rolePoints}/${weights.role}. ${rolePoints ? best.target + ' compared with ' + job.role : 'No matching target role for ' + job.role}.`,
    `Experience ${expPoints}/${weights.experience}. ${experience}`,
    ...notes,
  ];

  return { matchScore: Math.max(0, Math.min(100, total)), matchReason: reasons.join('\n') };
}
