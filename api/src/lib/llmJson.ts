import { z } from 'zod';

/**
 * Strips markdown code fences (```json ... ``` or ``` ... ```) and trims
 * surrounding prose before extracting the outermost JSON object or array.
 */
export function sanitizeLlmJsonString(raw: string): string {
  let cleaned = raw.trim();

  // Remove fenced markdown blocks if present
  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch?.[1]) {
    cleaned = fenceMatch[1].trim();
  }

  // Locate first JSON delimiter if LLM included leading/trailing commentary
  const firstBrace = cleaned.indexOf('{');
  const firstBracket = cleaned.indexOf('[');
  let start = -1;
  let end = -1;

  if (firstBrace !== -1 && (firstBracket === -1 || firstBrace < firstBracket)) {
    start = firstBrace;
    end = cleaned.lastIndexOf('}');
  } else if (firstBracket !== -1) {
    start = firstBracket;
    end = cleaned.lastIndexOf(']');
  }

  if (start !== -1 && end > start) {
    cleaned = cleaned.slice(start, end + 1);
  }

  return cleaned.trim();
}

export type LlmParseResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string; rawPreview: string };

/**
 * Safely parses and validates LLM JSON output against a Zod schema.
 * Never throws; returns a typed discriminated union so callers avoid 500 errors.
 */
export function parseLlmJson<T>(raw: string, schema: z.ZodType<T>): LlmParseResult<T> {
  const sanitized = sanitizeLlmJsonString(raw);
  const rawPreview = sanitized.slice(0, 200);

  let parsed: unknown;
  try {
    parsed = JSON.parse(sanitized);
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? `Invalid JSON: ${err.message}` : 'Invalid JSON from model',
      rawPreview,
    };
  }

  const result = schema.safeParse(parsed);
  if (!result.success) {
    return {
      ok: false,
      error: result.error.issues.map((i) => `${i.path.join('.') || 'root'}: ${i.message}`).join('; '),
      rawPreview,
    };
  }

  return { ok: true, data: result.data };
}
