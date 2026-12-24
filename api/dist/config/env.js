import dotenv from 'dotenv';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
dotenv.config({
    path: ['../../../.env.local', '../../../.env', '../../.env'].map((path) => fileURLToPath(new URL(path, import.meta.url))),
});
const boolFlag = (defaultValue) => z
    .string()
    .optional()
    .transform((val) => {
    if (val === undefined || val === '')
        return defaultValue;
    return val.toLowerCase() === 'true' || val === '1';
});
const csvList = (defaultValue) => z
    .string()
    .optional()
    .transform((val) => (val ?? defaultValue)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean));
const envSchema = z.object({
    PORT: z.coerce.number().int().positive().default(4000),
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    DATABASE_URL: z.string().optional(),
    CORS_ORIGIN: z.string().default('http://localhost:5173'),
    JWT_SECRET: z.string().min(16).default('dev-jwt-secret-change-in-production-0000'),
    ENCRYPTION_KEY: z
        .string()
        .regex(/^[0-9a-fA-F]{64}$/, 'ENCRYPTION_KEY must be a 64-char hex string (32 bytes)')
        .default('0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'),
    CRON_SECRET: z.string().min(8).default('dev-cron-secret-change-me'),
    SESSION_CROSS_SITE: boolFlag(false),
    GEMINI_MODEL: z.string().regex(/^[a-zA-Z0-9.-]+$/).default('gemini-3.5-flash-lite'),
    GEMINI_API_KEY: z.string().optional().default(''),
    // Secondary lightweight free LLM fallback (when Gemini fails or quota/location is rejected)
    GROQ_API_KEY: z.string().optional().default(''),
    GROQ_MODEL: z.string().regex(/^[a-zA-Z0-9._:/-]+$/).default('llama-3.1-8b-instant'),
    OPENROUTER_API_KEY: z.string().optional().default(''),
    OPENROUTER_MODEL: z.string().regex(/^[a-zA-Z0-9._:/-]+$/).default('meta-llama/llama-3.1-8b-instruct:free'),
    FALLBACK_LLM_URL: z.string().optional().default(''),
    FALLBACK_LLM_API_KEY: z.string().optional().default(''),
    FALLBACK_LLM_MODEL: z.string().optional().default(''),
    ENABLE_FREE_POLLINATIONS_FALLBACK: boolFlag(true),
    ENABLE_DISCOVERY_LLM: boolFlag(false),
    // Backend-only source feature flags (never exposed as internal debug notes in UI)
    ENABLE_GREENHOUSE: boolFlag(true),
    ENABLE_LEVER: boolFlag(true),
    ENABLE_ASHBY: boolFlag(true),
    ENABLE_HIMALAYAS: boolFlag(true),
    ENABLE_REMOTIVE: boolFlag(true),
    ENABLE_NAUKRI: boolFlag(true),
    ENABLE_INDEED: boolFlag(true),
    ENABLE_UNSTOP: boolFlag(true),
    ENABLE_INTERNSHALA: boolFlag(true),
    ENABLE_TIMESJOBS: boolFlag(true),
    ENABLE_JOBICY: boolFlag(true),
    INDIA_PREFERENCE_RATIO: z.coerce.number().min(0.5).max(1).default(0.9),
    INDIA_JOB_QUERIES: csvList('software engineer,react developer,backend developer,full stack developer,data analyst'),
    GREENHOUSE_SLUGS: csvList('groww,gitlab'),
    LEVER_SLUGS: csvList('meesho'),
    ASHBY_SLUGS: csvList('linear,perplexity'),
    TELEGRAM_BOT_USERNAME: z.string().regex(/^[a-zA-Z0-9_]*$/).default(''),
    VAPID_PUBLIC_KEY: z.string().trim().default(''),
    VAPID_PRIVATE_KEY: z.string().trim().default(''),
    VAPID_SUBJECT: z.string().trim().default(''),
    TELEGRAM_BOT_TOKEN: z.string().optional().default(''),
    TELEGRAM_WEBHOOK_SECRET: z.string().optional().default(''),
    TELEGRAM_WEBHOOK_URL: z.string().optional().default(''),
    RENDER_EXTERNAL_URL: z.string().optional().default(''),
    TELEGRAM_POLLING: z
        .string()
        .optional()
        .transform((val) => {
        if (val === undefined || val === '')
            return undefined;
        return val.toLowerCase() === 'true' || val === '1';
    }),
    INSTAGRAM_SESSION_ID: z.string().optional().default(''),
    KEEP_ALIVE_ENABLED: boolFlag(true),
});
export const env = envSchema.parse(process.env);
if (env.NODE_ENV === 'production' && (env.ENCRYPTION_KEY === '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef' || env.CRON_SECRET.startsWith('dev-') || env.CRON_SECRET.startsWith('replace-with'))) {
    throw new Error('Configure production ENCRYPTION_KEY and CRON_SECRET.');
}
if (env.SESSION_CROSS_SITE && env.NODE_ENV !== 'production')
    throw new Error('Cross-site sessions require production HTTPS.');
