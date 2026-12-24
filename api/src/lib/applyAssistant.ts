import { z } from 'zod';
import { env } from '../config/env.js';
import { HttpError } from '../middleware/errorHandler.js';
import { extract, webUrl } from './gemini.js';
import { callLightweightFallback, type FallbackProvider } from './lightweightLlm.js';
import { prisma } from './prisma.js';
import { resolveKey } from './queue.js';
import type { Part } from './uploads.js';

export const answerQuestionInputSchema = z.object({
  question: z.string().trim().min(2).max(1000),
  fieldType: z.enum(['text', 'textarea', 'select', 'radio', 'checkbox', 'number']).default('textarea'),
  options: z.array(z.string().trim().max(200)).max(50).optional(),
  maxLength: z.number().int().min(10).max(10000).nullish(),
  pageUrl: webUrl.optional(),
  jobContext: z.object({
    jobLeadId: z.string().min(1).max(128).optional(),
    company: z.string().trim().max(200).optional(),
    role: z.string().trim().max(200).optional(),
    descriptionSnippet: z.string().trim().max(2500).optional(),
  }).optional(),
  tone: z.enum(['concise', 'star', 'technical']).default('concise'),
  userHint: z.string().trim().max(500).optional(),
}).strict();

export const answerQuestionOutputSchema = z.object({
  answer: z.string().trim().min(1).max(5000),
  selectedOption: z.string().trim().max(200).optional(),
  confidence: z.enum(['HIGH', 'MEDIUM', 'NEEDS_INPUT']).optional(),
  usedEvidence: z.array(z.string().trim().max(200)).max(8).optional(),
  missingFacts: z.array(z.string().trim().max(150)).max(6).optional(),
});

export type AnswerQuestionInput = z.infer<typeof answerQuestionInputSchema>;
export type AnswerQuestionOutput = z.infer<typeof answerQuestionOutputSchema>;

export type AssistantProfile = {
  fullName: string;
  email: string;
  phone: string;
  location: string;
  linkedinUrl: string;
  githubUrl: string;
  portfolioUrl: string;
  experienceLevel: string;
  yearsOfExperience: number | null;
  targetRoles: string[];
  skills: string[];
  workModes: string[];
  rawResumeText: string;
  parsedJson: unknown;
};

export type AssistantJobContext = {
  company: string;
  role: string;
  skills: string[];
  summary: string;
};

export type AnswerQuestionResponse = {
  answer: string;
  selectedOption: string;
  confidence: 'HIGH' | 'MEDIUM' | 'NEEDS_INPUT';
  usedEvidence: string[];
  missingFacts: string[];
  modelUsed: string;
  provider: 'profile' | 'gemini' | 'groq' | 'openrouter' | 'custom' | 'pollinations' | 'local';
  fallbackUsed: boolean;
  primaryError?: string;
};

function trimToMaxLength(text: string, maxLength?: number | null): string {
  const clean = text.trim();
  if (!maxLength || clean.length <= maxLength) return clean;
  if (maxLength < 20) return clean.slice(0, maxLength);
  const sliced = clean.slice(0, maxLength - 1).replace(/\s+\S*$/, '').trim();
  return (sliced || clean.slice(0, maxLength - 1)) + '…';
}

function pickExactOption(candidate: string, options?: string[]): string {
  if (!options?.length || !candidate) return '';
  const norm = (s: string) => s.trim().toLowerCase();
  const exact = options.find(o => norm(o) === norm(candidate));
  if (exact) return exact;
  return options.find(o => norm(o).includes(norm(candidate)) || norm(candidate).includes(norm(o))) || '';
}

function deterministicFastPath(
  input: AnswerQuestionInput,
  profile: AssistantProfile,
): AnswerQuestionResponse | null {
  const q = input.question.trim();
  const qLower = q.toLowerCase();
  const isBehavioral = /\b(?:describe|explain|tell us|why|how|example|project|challenge|conflict|achievement)\b/i.test(q);
  if (isBehavioral && q.length > 35) return null;

  const first = profile.fullName.trim().split(/\s+/)[0] || '';
  const last = profile.fullName.trim().split(/\s+/).slice(1).join(' ');

  const hit = (answer: string, evidence: string): AnswerQuestionResponse | null => {
    if (!answer) return null;
    const clipped = trimToMaxLength(answer, input.maxLength);
    return {
      answer: clipped,
      selectedOption: pickExactOption(clipped, input.options),
      confidence: 'HIGH',
      usedEvidence: [evidence],
      missingFacts: [],
      modelUsed: 'profile-direct',
      provider: 'profile',
      fallbackUsed: false,
    };
  };

  if (/^(?:what is your |enter |your )?(?:full |legal )?name\??$/i.test(qLower)) return hit(profile.fullName, 'Full name');
  if (/^(?:what is your |enter )?(?:first|given) name\??$/i.test(qLower)) return hit(first, 'First name');
  if (/^(?:what is your |enter )?(?:last|family) name\??$/i.test(qLower)) return hit(last, 'Last name');
  if (/^(?:what is your |enter )?e?-?mail(?: address)?\??$/i.test(qLower)) return hit(profile.email, 'Email');
  if (/^(?:what is your |enter )?(?:phone|mobile|contact)(?: number)?\??$/i.test(qLower)) return hit(profile.phone, 'Phone');
  if (/^(?:what is your |enter )?(?:current )?(?:city|location)\??$/i.test(qLower)) return hit(profile.location, 'Location');
  if (/\blinkedin\b/i.test(qLower) && q.length < 75) return hit(profile.linkedinUrl, 'LinkedIn URL');
  if (/\bgithub\b/i.test(qLower) && q.length < 75) return hit(profile.githubUrl, 'GitHub URL');
  if (/\b(?:portfolio|personal website|website)\b/i.test(qLower) && q.length < 75) return hit(profile.portfolioUrl, 'Portfolio URL');
  if (/^(?:how many |total |what is your )?years of(?: overall| total| relevant)? experience\??$/i.test(qLower) && profile.yearsOfExperience != null) {
    return hit(
      input.fieldType === 'number' ? String(profile.yearsOfExperience) : `${profile.yearsOfExperience} years`,
      `Years of experience: ${profile.yearsOfExperience}`,
    );
  }
  return null;
}

export function synthesizeLocalResumeDraft(
  input: AnswerQuestionInput,
  profile: AssistantProfile,
  job?: AssistantJobContext,
): AnswerQuestionResponse {
  const qLower = input.question.toLowerCase();
  const parsedObj = profile.parsedJson && typeof profile.parsedJson === 'object' ? (profile.parsedJson as Record<string, unknown>) : {};
  const projects = Array.isArray(parsedObj.projects)
    ? parsedObj.projects.filter((p): p is string => typeof p === 'string' && p.trim().length > 0).slice(0, 2)
    : [];
  const skills = profile.skills.slice(0, 8);
  const expText = profile.yearsOfExperience != null
    ? `${profile.yearsOfExperience}+ years of hands-on experience`
    : profile.experienceLevel && profile.experienceLevel !== 'UNKNOWN'
      ? `${profile.experienceLevel.toLowerCase()}-level experience`
      : 'practical experience';

  const missingFacts: string[] = [];
  if (/\b(?:notice period|joining|earliest start|when can you start)\b/i.test(qLower)) {
    missingFacts.push('Confirm your exact notice period / earliest start date');
  }
  if (/\b(?:ctc|salary|compensation|pay|stipend)\b/i.test(qLower)) {
    missingFacts.push('Confirm your current/expected compensation');
  }
  if (/\b(?:visa|sponsorship|relocat|work authorization)\b/i.test(qLower)) {
    missingFacts.push('Confirm work authorization / relocation availability');
  }

  let draft = '';
  if (missingFacts.length > 0) {
    draft = [
      `Based on my background (${expText}${skills.length ? ` with ${skills.slice(0, 4).join(', ')}` : ''}), I am excited to move forward with ${job?.company || 'your team'}.`,
      `[Please confirm before submitting: ${missingFacts.join('; ')}.]`,
    ].join(' ');
  } else if (/\bwhy\b/i.test(qLower) && (job?.company || job?.role)) {
    draft = [
      `I am applying for the ${job.role || 'role'}${job.company ? ` at ${job.company}` : ''} because it aligns strongly with my ${expText} in ${skills.slice(0, 5).join(', ') || 'software development'}.`,
      projects[0] ? `Previously, I built ${projects[0]}, which prepared me well to contribute to ${job.company || 'your engineering team'}.` : '',
    ].filter(Boolean).join(' ');
  } else {
    const projectLine = projects.length ? ` Highlights include ${projects.join(' and ')}.` : '';
    const roleLine = profile.targetRoles.length ? ` targeting ${profile.targetRoles.slice(0, 2).join(' / ')} roles` : '';
    draft = `I bring ${expText}${roleLine}, specializing in ${skills.slice(0, 6).join(', ') || 'modern software engineering'}.${projectLine}`;
  }

  const trimmed = trimToMaxLength(draft, input.maxLength);
  return {
    answer: trimmed,
    selectedOption: pickExactOption(trimmed, input.options),
    confidence: missingFacts.length > 0 ? 'NEEDS_INPUT' : 'MEDIUM',
    usedEvidence: [...skills.slice(0, 3), ...projects.slice(0, 1)].filter(Boolean),
    missingFacts,
    modelUsed: 'resume-local',
    provider: 'local',
    fallbackUsed: true,
  };
}

export type AnswerQuestionDeps = {
  loadProfileAndJob?: (
    userId: string,
    input: AnswerQuestionInput,
  ) => Promise<{ geminiApiKeyEnc: string | null; profile: AssistantProfile | null; job?: AssistantJobContext }>;
  geminiExtract?: (
    key: string,
    task: string,
    parts: Part[],
    schema: z.ZodType<AnswerQuestionOutput>,
  ) => Promise<AnswerQuestionOutput>;
  fallbackLlm?: typeof callLightweightFallback;
  providersOverride?: FallbackProvider[];
};

async function defaultLoadProfileAndJob(userId: string, input: AnswerQuestionInput) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      geminiApiKeyEnc: true,
      profile: {
        select: {
          fullName: true, email: true, phone: true, location: true,
          linkedinUrl: true, githubUrl: true, portfolioUrl: true,
          experienceLevel: true, yearsOfExperience: true, targetRoles: true,
          skills: true, workModes: true, rawResumeText: true, parsedJson: true,
        },
      },
    },
  });
  if (!user) throw new HttpError(401, 'Account not found.');

  let job: AssistantJobContext | undefined;
  const ctx = input.jobContext;
  if (ctx?.jobLeadId || input.pageUrl) {
    const matchedLead = await prisma.jobLead.findFirst({
      where: ctx?.jobLeadId
        ? { id: ctx.jobLeadId, OR: [{ ownerId: userId }, { ownerId: null }] }
        : {
            OR: [{ ownerId: userId }, { ownerId: null }],
            AND: [{ OR: [{ applyUrl: input.pageUrl }, { sourceUrl: input.pageUrl }] }],
          },
      select: { company: true, role: true, skills: true, summary: true, rawSourceText: true },
    });
    if (matchedLead) {
      job = {
        company: ctx?.company || matchedLead.company,
        role: ctx?.role || matchedLead.role,
        skills: matchedLead.skills,
        summary: ctx?.descriptionSnippet || matchedLead.summary || matchedLead.rawSourceText?.slice(0, 1200) || '',
      };
    }
  }
  if (!job && (ctx?.company || ctx?.role || ctx?.descriptionSnippet)) {
    job = {
      company: ctx.company || '',
      role: ctx.role || '',
      skills: [],
      summary: ctx.descriptionSnippet || '',
    };
  }

  return {
    geminiApiKeyEnc: user.geminiApiKeyEnc,
    profile: user.profile,
    job,
  };
}

export async function answerApplicationQuestion(
  userId: string,
  rawInput: unknown,
  deps: AnswerQuestionDeps = {},
): Promise<AnswerQuestionResponse> {
  const input = answerQuestionInputSchema.parse(rawInput);
  const { geminiApiKeyEnc, profile, job } = await (deps.loadProfileAndJob ?? defaultLoadProfileAndJob)(userId, input);

  if (!profile) {
    throw new HttpError(404, 'Upload or save your resume in Profile & Resume first.');
  }

  const fast = deterministicFastPath(input, profile);
  if (fast) return fast;

  const parsedObj = profile.parsedJson && typeof profile.parsedJson === 'object' ? (profile.parsedJson as Record<string, unknown>) : {};
  const promptPayload = {
    question: input.question,
    fieldType: input.fieldType,
    options: input.options,
    maxLength: input.maxLength ?? undefined,
    tone: input.tone,
    userHint: input.userHint || undefined,
    candidate: {
      fullName: profile.fullName,
      location: profile.location,
      experienceLevel: profile.experienceLevel,
      yearsOfExperience: profile.yearsOfExperience,
      targetRoles: profile.targetRoles,
      skills: profile.skills.slice(0, 40),
      workModes: profile.workModes,
      projects: Array.isArray(parsedObj.projects) ? parsedObj.projects.slice(0, 8) : [],
      resumeExcerpt: profile.rawResumeText.slice(0, 4500),
    },
    job: job || undefined,
  };

  const taskInstruction = [
    'Draft a truthful first-person answer to a job application screening question grounded ONLY in the candidate resume profile and optional job context.',
    'NEVER invent employers, dates, degrees, certifications, metrics, salaries, notice periods, or visa details not present in the candidate data.',
    'If the question requires unprovided personal facts (like exact notice period, salary/CTC numbers, or relocation willingness), give a clear customizable template and list the missing items in `missingFacts` with confidence "NEEDS_INPUT".',
    input.maxLength ? `Keep the final answer strictly under ${input.maxLength} characters.` : 'Keep answers focused, natural, and crisp (typically 2-5 sentences unless technical/STAR detail is requested).',
    input.options?.length ? `If options are provided, set selectedOption to an exact item from options (${input.options.join(' | ')}).` : '',
  ].filter(Boolean).join(' ');

  const key = resolveKey(geminiApiKeyEnc);
  let primaryError: string | undefined;

  if (key) {
    try {
      const geminiFn = deps.geminiExtract ?? extract;
      const result = await geminiFn(
        key,
        taskInstruction,
        [{ text: JSON.stringify(promptPayload) }],
        answerQuestionOutputSchema,
      );
      const answer = trimToMaxLength(result.answer, input.maxLength);
      return {
        answer,
        selectedOption: pickExactOption(result.selectedOption || answer, input.options),
        confidence: result.confidence || 'MEDIUM',
        usedEvidence: result.usedEvidence || [],
        missingFacts: result.missingFacts || [],
        modelUsed: env.GEMINI_MODEL,
        provider: 'gemini',
        fallbackUsed: false,
      };
    } catch (err) {
      primaryError = err instanceof Error ? err.message : 'Gemini unavailable';
      console.warn('[applyAssistant:gemini-failed]', primaryError);
    }
  } else {
    primaryError = 'Gemini key not configured';
  }

  try {
    const fallbackRunner = deps.fallbackLlm ?? callLightweightFallback;
    const secondary = await fallbackRunner({
      systemPrompt:
        taskInstruction +
        ' Return JSON with keys: answer (string), selectedOption (string), confidence ("HIGH"|"MEDIUM"|"NEEDS_INPUT"), usedEvidence (string[]), missingFacts (string[]).',
      userPrompt: JSON.stringify(promptPayload),
      schema: answerQuestionOutputSchema,
      providers: deps.providersOverride,
    });
    const answer = trimToMaxLength(secondary.data.answer, input.maxLength);
    return {
      answer,
      selectedOption: pickExactOption(secondary.data.selectedOption || answer, input.options),
      confidence: secondary.data.confidence || 'MEDIUM',
      usedEvidence: secondary.data.usedEvidence || [],
      missingFacts: secondary.data.missingFacts || [],
      modelUsed: secondary.modelUsed,
      provider: secondary.provider,
      fallbackUsed: true,
      primaryError,
    };
  } catch (err) {
    console.warn('[applyAssistant:secondary-failed]', err instanceof Error ? err.message : err);
  }

  const localDraft = synthesizeLocalResumeDraft(input, profile, job);
  return {
    ...localDraft,
    primaryError,
  };
}
