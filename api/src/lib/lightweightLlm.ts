import { z } from 'zod';
import { env } from '../config/env.js';
import { parseLlmJson } from './llmJson.js';

export type LightweightModelResult<T> = {
  data: T;
  modelUsed: string;
  provider: 'custom' | 'groq' | 'openrouter' | 'pollinations';
};

export function redactContactPii(text: string): string {
  return text
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[redacted-email]')
    .replace(/(?:\+?\d[\d\s().-]{7,}\d)/g, '[redacted-phone]');
}

const openAiEnvelope = z.object({
  choices: z.array(
    z.object({
      message: z.object({
        content: z.string().optional().nullable(),
      }).optional(),
    }),
  ).optional(),
});

export type FallbackProvider = {
  provider: LightweightModelResult<unknown>['provider'];
  endpoint: string;
  model: string;
  apiKey?: string;
  unauthenticated?: boolean;
  extraHeaders?: Record<string, string>;
};

export function configuredLightweightProviders(cfg = env): FallbackProvider[] {
  const list: FallbackProvider[] = [];
  if (cfg.FALLBACK_LLM_URL.trim() && cfg.FALLBACK_LLM_MODEL.trim()) {
    list.push({
      provider: 'custom',
      endpoint: cfg.FALLBACK_LLM_URL.trim(),
      model: cfg.FALLBACK_LLM_MODEL.trim(),
      apiKey: cfg.FALLBACK_LLM_API_KEY.trim() || undefined,
    });
  }
  if (cfg.GROQ_API_KEY.trim()) {
    list.push({
      provider: 'groq',
      endpoint: 'https://api.groq.com/openai/v1/chat/completions',
      model: cfg.GROQ_MODEL,
      apiKey: cfg.GROQ_API_KEY.trim(),
    });
  }
  if (cfg.OPENROUTER_API_KEY.trim()) {
    list.push({
      provider: 'openrouter',
      endpoint: 'https://openrouter.ai/api/v1/chat/completions',
      model: cfg.OPENROUTER_MODEL,
      apiKey: cfg.OPENROUTER_API_KEY.trim(),
      extraHeaders: { 'X-Title': 'Refill Apply Assistant' },
    });
  }
  if (cfg.ENABLE_FREE_POLLINATIONS_FALLBACK) {
    list.push({
      provider: 'pollinations',
      endpoint: 'https://text.pollinations.ai/openai',
      model: 'openai-fast',
      unauthenticated: true,
    });
  }
  return list;
}

async function queryOpenAiJson<T>(
  p: FallbackProvider,
  systemPrompt: string,
  userPrompt: string,
  schema: z.ZodType<T>,
): Promise<T> {
  const safePrompt = p.unauthenticated ? redactContactPii(userPrompt) : userPrompt;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...p.extraHeaders,
  };
  if (p.apiKey) headers['Authorization'] = `Bearer ${p.apiKey}`;

  const response = await fetch(p.endpoint, {
    method: 'POST',
    headers,
    signal: AbortSignal.timeout(20000),
    body: JSON.stringify({
      model: p.model,
      temperature: 0.2,
      max_tokens: 900,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: systemPrompt + ' Respond ONLY with valid JSON.' },
        { role: 'user', content: safePrompt },
      ],
    }),
  });

  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`${p.provider} HTTP ${response.status}`);
  }

  const rawText = await response.text();
  let content = rawText;
  try {
    const asJson = JSON.parse(rawText);
    const wrapped = openAiEnvelope.safeParse(asJson);
    const extracted = wrapped.success ? wrapped.data.choices?.[0]?.message?.content : undefined;
    if (extracted) {
      content = extracted;
    } else if (asJson && typeof asJson === 'object' && !Array.isArray(asJson) && !('choices' in asJson)) {
      const direct = schema.safeParse(asJson);
      if (direct.success) return direct.data;
    }
  } catch {
    /* Raw text response; let parseLlmJson attempt extraction below */
  }

  const parsed = parseLlmJson(content, schema);
  if (!parsed.ok) {
    throw new Error(`${p.provider} invalid JSON: ${parsed.fields.join(', ') || 'malformed response'}`);
  }
  return parsed.data;
}

export async function callLightweightFallback<T>(params: {
  systemPrompt: string;
  userPrompt: string;
  schema: z.ZodType<T>;
  providers?: FallbackProvider[];
}): Promise<LightweightModelResult<T>> {
  const providers = params.providers ?? configuredLightweightProviders();
  if (!providers.length) {
    throw new Error('No lightweight fallback model is configured.');
  }

  const errors: string[] = [];
  for (const p of providers) {
    try {
      const data = await queryOpenAiJson(p, params.systemPrompt, params.userPrompt, params.schema);
      return {
        data,
        modelUsed: `${p.model} (${p.provider})`,
        provider: p.provider,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'failed';
      errors.push(msg);
      console.warn('[llm:fallback]', p.provider, p.model, msg);
    }
  }
  throw new Error('All lightweight fallback models failed: ' + errors.join('; '));
}
