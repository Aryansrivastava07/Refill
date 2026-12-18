# Refill — Architecture, Features, Utilities & Data Crawling Guide

The former extension integration described in this historical overview has been retired. See [website applications](SITE_APPLICATIONS.md) for the current application, OAuth and deployment flows.


Comprehensive technical reference of **Refill** across the TypeScript Express API ([api/](../api/)), React 19 + Vite frontend ([web/](../web/)), standalone Python ingestion & async reel worker ([worker/](../worker/)), MV3 Chrome Extension ([extension/](../extension/)), PostgreSQL + `pgvector` schema ([schema.prisma](../api/prisma/schema.prisma)), and GitHub Actions workflows ([scheduler.yml](../.github/workflows/scheduler.yml)).

---

## 1. System Architecture & Runtime Components

Refill splits real-time user workflows from batch crawling and heavy media capture:
- **Express API ([api/src/index.ts](../api/src/index.ts)):** Cookie auth, workspace/profile management, read-only job discovery & NL search, `pgvector` hybrid matching, dual-model Apply Assistant, CV tailoring + deterministic verification/ATS checks, and Telegram webhook/polling.
- **Python Worker ([worker/](../worker/)):** Scheduled India job crawling (`JobSpy`, direct ATS APIs, `Unstop`, public `Telegram` channels), deterministic regex + Groq/Gemini Flash-Lite enrichment, canonical deduplication, 768-dim `gemini-embedding-001` generation, and async `IngestionTask` (`yt-dlp`) reel extraction.
- **Web SPA ([web/src/](../web/src/)) & Extension ([extension/](../extension/)):** Queue/Leads/Applied/Social dashboards, async reel polling, live LaTeX CV builder with ATS & claim checks, and floating application assistant.

```mermaid
flowchart TB
  subgraph Clients
    WEB[React SPA - web/src]
    EXT[Chrome Extension MV3 - extension/]
    TG[Telegram Bot Users]
  end

  subgraph Schedulers
    GHA_PY[GitHub Actions scheduler.yml - Python 3.12 Worker]
    GHA_DIG[GitHub Actions scheduler.yml - Digest checks every 15 minutes]
    KA[GitHub Actions keepalive.yml + In-process startKeepAlive]
  end

  subgraph API [Express API - api/src/index.ts]
    AUTH[/api/auth - Scrypt + Cookie Sessions/]
    WORK[/api/workspace - Profile, Leads, Tasks, CV, Bot/]
    DISC[/api/discovery - Read-Only + Filters & NL Search/]
    EXTAPI[/api/extension/profile & /answer-question/]
    CRON[/api/cron/morning-digest - HMAC X-Cron-Secret/]
    TGR[/api/telegram/webhook & Long Polling/]
  end

  subgraph Worker [Python Worker - worker/]
    CRAWL[Crawlers: JobSpy IN, Greenhouse/Lever/Ashby, Unstop, t.me/s/]
    NORM[Deterministic Regex -> Groq llama-3.1-8b -> Gemini Flash-Lite]
    DEDUP[Canonical SHA-256 Dedup & >30d Freshness Gate]
    EMB[Gemini gemini-embedding-001 768-dim]
    REEL[Async reel_worker.py - FOR UPDATE SKIP LOCKED + yt-dlp]
  end

  subgraph AI [Express AI & Quality Layer]
    GEM[Primary: Gemini Flash-Lite + Fallback: Groq/OpenRouter/Pollinations]
    CVQ[Pure TS Verifier: cvVerifier.ts + atsChecker.ts]
  end

  DB[(PostgreSQL / Neon + pgvector HNSW)]

  WEB --> AUTH & WORK & DISC
  EXT --> EXTAPI
  TG <--> TGR
  GHA_PY --> Worker
  GHA_DIG --> CRON
  KA --> API
  WORK --> AI
  REEL --> DB
  CRAWL --> NORM --> DEDUP --> EMB --> DB
  API <--> DB
```

---

## 2. How the Application Works (End-to-End Flows)

### A. Authentication, Session & Security Model
1. **Password & Cookie Sessions ([auth.ts](../api/src/routes/auth.ts)):**
   - Passwords are hashed using Node's `crypto.scrypt` with a 16-byte random salt and verified with `timingSafeEqual`.
   - Sessions store a SHA-256 hash of a 32-byte random hex token in PostgreSQL (`Session`) and issue an `HttpOnly` cookie (`refill_session`, 7-day lifetime, `sameSite: 'none'` when `SESSION_CROSS_SITE=true`).
2. **Origin & CSRF Guard ([index.ts](../api/src/index.ts)):**
   - Mutating requests (`POST`/`PUT`/`PATCH`/`DELETE`) to `/api/auth/*` and `/api/workspace/*` require `X-Refill-Request: 1` and an `Origin` matching `CORS_ORIGIN`.
3. **BYOK Secret Encryption ([crypto.ts](../api/src/lib/crypto.ts)):**
   - Personal Gemini API keys entered in **Integrations** are encrypted at rest with `AES-256-GCM` using `ENCRYPTION_KEY`, falling back to server `env.GEMINI_API_KEY` if unset.
4. **Extension Bearer Tokens ([integrations.ts](../api/src/routes/integrations.ts)):**
   - Generates a 64-hex token stored as SHA-256 (`User.extensionTokenHash`). Only Chrome extension origins (`chrome-extension://*`) are allowed via CORS on `/api/extension/*`.
5. **Dual-Mode Telegram Transport ([lib/telegram.ts](../api/src/lib/telegram.ts), [routes/telegram.ts](../api/src/routes/telegram.ts)):**
   - In production (`RENDER_EXTERNAL_URL` or `TELEGRAM_WEBHOOK_URL` set), registers an HTTPS webhook with `X-Telegram-Bot-Api-Secret-Token` and responds `200` immediately while processing messages asynchronously.
   - Locally (when `TELEGRAM_POLLING=true` and no webhook origin is set), deletes the webhook and runs `getUpdates` long polling.

### B. Candidate Onboarding, Profile Embeddings & `pgvector` Hybrid Matching
1. **Resume Upload / Parse (`POST /api/workspace/profile` & `PUT /api/workspace/profile` in [workspace.ts](../api/src/routes/workspace.ts)):**
   - Accepts PDF (`inlineData`), DOCX (`word/document.xml` parsed with `yauzl` + `saxes` rejecting `doctype`), UTF-8 TXT ([uploads.ts](../api/src/lib/uploads.ts)), or raw text (`<= 4 MB` / `<= 100k` chars).
   - Generates a 768-dimensional embedding via `gemini-embedding-001` ([embeddings.ts](../api/src/lib/embeddings.ts)) from canonical roles, level, experience years, skills, work modes, location, and projects, persisting it into `CandidateProfile.embedding` (`vector(768)`).
   - Triggers `syncUserQueue(userId)` immediately against the updated embedding.
2. **Two-Stage Hybrid Queue Matching ([queue.ts](../api/src/lib/queue.ts), [matching.ts](../api/src/lib/matching.ts), [aiMatching.ts](../api/src/lib/aiMatching.ts)):**
   - **Stage 1 (`pgvector` SQL Hybrid Shortlist):** When `CandidateProfile.embedding` exists, queries open `JobLead` rows ordered by cosine distance (`embedding <=> $1::vector`), enforcing `isIndiaEligible` preference, strict experience overlap (`minYearsExp <= years + 1.0` and `maxYearsExp >= years - 2.0`), and 30-day freshness (`postedAt >= NOW() - INTERVAL '30 days'`). Falls back to deterministic `rank()` if no embedding is stored yet.
   - **Stage 2 (`aiRankJobs`):** Sends only the top 15 shortlisted candidates into Gemini batch reranking (`45%` stack/projects, `30%` role alignment, `15%` experience, `10%` work mode/location), cutting LLM volume while eliminating senior/fresher mismatches.
   - **90% India Curation Filter ([indiaPreference.ts](../api/src/lib/indiaPreference.ts)):** Drops `FOREIGN`-only global listings (unless the candidate profile targets a non-India region) and preserves up to 90% India jobs (`INDIA_PREFERENCE_RATIO=0.9`).
3. **Morning Queue Selection ([morningQueue.ts](../api/src/lib/morningQueue.ts)):**
   - Retains all non-expired user-owned leads (`ownerId === userId`) regardless of score + up to **6** curated open matches (`matchScore >= 50`, `status = QUEUED`).

### C. Async Social / Reel Extraction Queue & Separate Apply-URL Mapping
1. **Non-Blocking Express Capture ([capture.ts](../api/src/lib/capture.ts), [workspace.ts](../api/src/routes/workspace.ts), [telegram.ts](../api/src/routes/telegram.ts)):**
   - Express never spawns `python -c yt-dlp` (`enableYtDlp: false`).
   - When a submitted URL is a heavy social/video link (`instagram.com`, `instagr.am`, `tiktok.com`, `youtube.com`, `youtu.be`) with short or missing caption text (<80 chars), `POST /api/workspace/leads` inserts an `IngestionTask` row (`status = 'PENDING'`, `taskType = 'REEL_EXTRACT'`) and returns **HTTP `202`** (`{ taskId, status: "PROCESSING" }`).
   - Web UI ([Personal.tsx](../web/src/Personal.tsx)) polls `GET /api/workspace/tasks/:id` every 3s until `COMPLETED` or `FAILED` and refreshes leads automatically.
2. **Async Python Reel Worker ([reel_worker.py](../worker/reel_worker.py)):**
   - Claims queued tasks atomically with `SELECT ... FROM "IngestionTask" WHERE status = 'PENDING' AND attempts < max_attempts ORDER BY created_at ASC FOR UPDATE SKIP LOCKED LIMIT 1`.
   - Downloads short MP4 (`<= 12 MB`) + captions via `yt-dlp`, crawls caption/bio URLs, runs multimodal Gemini (`video/mp4` + caption) or Groq fallback, resolves/unwraps the clean external `applyUrl`, embeds with `gemini-embedding-001`, upserts the user-owned `JobLead` + `QueueItem`, and marks the task `COMPLETED`.
3. **Strict `applyUrl` vs `sourceUrl` Separation ([publicPost.ts](../api/src/lib/publicPost.ts), [jobDetails.ts](../api/src/lib/jobDetails.ts)):**
   - `isSocialPostUrl` / `isSharedPostUrl` prevent `instagram.com`, `t.me`, LinkedIn feed/posts (`/posts/`, `/feed/`, `/pulse/`), `x.com`, `youtube.com`, `tiktok.com`, or `reddit.com` links from entering `applyUrl`.

### D. Dual-Model Form Application Assistant Bot
Shared across **Web Floating Widget** ([ApplyBotWidget.tsx](../web/src/ApplyBotWidget.tsx)), **Chrome Extension MV3** ([extension/content.js](../extension/content.js)), and **Telegram `/ask`** using `answerApplicationQuestion` ([applyAssistant.ts](../api/src/lib/applyAssistant.ts)):
1. **Deterministic Fast-Path (`profile-direct`):** Identity, URLs, city, and experience answered directly (`0` LLM calls).
2. **Model 1 — Gemini (`gemini-3.5-flash-lite` -> `gemini-3.1-flash-lite`)**.
3. **Model 2 — Lightweight Fallback ([lightweightLlm.ts](../api/src/lib/lightweightLlm.ts)):** Fails over through `FALLBACK_LLM_URL` -> Groq `llama-3.1-8b-instant` -> OpenRouter -> Pollinations (with PII redacted).
4. **Local Safety Net (`resume-local`):** Editable template flagging missing facts (`confidence: 'NEEDS_INPUT'`).

### E. Tailored CV Builder, Canonical Verifier & ATS Parseability Checker
1. **Generation & Canonical Verification (`POST /api/workspace/cv` in [workspace.ts](../api/src/routes/workspace.ts) + [cvVerifier.ts](../api/src/lib/cvVerifier.ts)):**
   - Strips placeholders/nulls, generates tailored plain-text + structured CV + `changelog` via Gemini.
   - Pure TypeScript verifier compares every `Experience` (`company`, `roleTitle`, `dateRange`), `Education` (`institution`, `degree`), and `yearsOfExperience` claim against canonical `CandidateProfile` / `rawResumeText` (`ERROR` violations trigger 1 automatic corrective retry prompt listing exact violations).
   - Skills introduced purely for JD tailoring without backing in the candidate's profile/projects are surfaced cleanly as `UNVERIFIED_SKILL` (`WARN`).
2. **Plain-Code ATS Parseability Checker ([atsChecker.ts](../api/src/lib/atsChecker.ts)):**
   - Runs zero-LLM static checks against structured CV, plain text, and canonical LaTeX (`buildCanonicalLatexPreview`): contact info visibility (catching `\fancyhead` traps), balanced braces `{}` & escaped LaTeX specials (`%`, `&`, `#`, `_`, `$`), single-column reading order (flagging `\begin{multicols}`, side-by-side minipages, tabular bullets), standard headings, bullet length (`<= 35` words), and deterministic JD keyword match %.
   - Surfaced directly in [CvBuilder.tsx](../web/src/CvBuilder.tsx) alongside live `.tex` (`classic`, `acm`, `modern` in [cvTemplates.ts](../web/src/cvTemplates.ts)) preview and export.

---

## 3. Data Crawling Architecture (`worker/` + GitHub Actions)

### A. Ingestion Triggers & Cadence

| Trigger | Schedule / Condition | Entry Point | Scope |
| --- | --- | --- | --- |
| **Telegram Channel Crawl** | Every 3h (`0 */3 * * *`) via [scheduler.yml](../.github/workflows/scheduler.yml) | `python -m worker.cli crawl --profile=telegram` | Incremental scrape of configured public `https://t.me/s/<channel>` channels tracked via `CrawlWatermark`, pre-LLM spam filtering, external apply-link unwrapping, LLM normalization, and 768-dim embeddings. |
| **Fresh India Crawl** | Every 6h (`20 5,11,17,23 * * *`) via [scheduler.yml](../.github/workflows/scheduler.yml) | `python -m worker.cli crawl --profile=fresh-india` | Python `JobSpy` India (Naukri, Indeed India, LinkedIn; Glassdoor with `PROXY_URLS`), Unstop JSON API, priority Indian ATS boards, Telegram channels. |
| **Full Nightly Crawl** | Daily `30 17 * * *` (`23:00 IST`) via [scheduler.yml](../.github/workflows/scheduler.yml) | `python -m worker.cli crawl --profile=full` | All curated Greenhouse/Lever/Ashby slugs in [indian_ats_companies.json](../worker/config/indian_ats_companies.json), extended `JobSpy` (72h window), Unstop, Telegram, plus >30d expired job pruning and missing embedding backfill. |
| **Morning Digest** | Every 15 minutes `*/15 * * * *` via [scheduler.yml](../.github/workflows/scheduler.yml) | `POST /api/cron/morning-digest` ([cron.ts](../api/src/routes/cron.ts)) | Telegram and Web Push recheck queued matches after each user’s preferred IST time. See [mobile setup](MOBILE.md). (`/api/cron/nightly-crawl` and `/fresh-crawl` return `410 Gone`.) |
| **Keep-Alive Pings** | Every 12m ([keepalive.yml](../.github/workflows/keepalive.yml)) & 14m in-process `startKeepAlive()` | `GET /healthz` ([index.ts](../api/src/index.ts)) | Keeps Express API warm without running heavy crawlers inside Node. |
| **Read-Only Discovery & On-Demand NL Search** | `GET /api/discovery` & `POST /api/discovery/search` | [index.ts](../api/src/index.ts), [nlSearch.ts](../api/src/lib/nlSearch.ts) | `GET /api/discovery` is strictly read-only with filters (`experienceLevel`, `minExp`, `maxExp`, `indiaOnly`, `workMode`, `source`). Explicit web search requests (`forceWeb: true`) can still query live boards via `crawlWebJobs()`. |

### B. Worker Modules & Sources (`worker/`)

| Component | Path | Responsibility |
| --- | --- | --- |
| **CLI Entry** | [cli.py](../worker/cli.py) | `python -m worker.cli crawl --profile=fresh-india\|full\|telegram\|ats [--dry-run]` and `reel-worker [--once]` |
| **JobSpy Crawler** | [jobspy_crawler.py](../worker/crawlers/jobspy_crawler.py) | Wraps `python-jobspy` across Naukri, Indeed India (`country_indeed="India"`), LinkedIn, optional Glassdoor (`PROXY_URLS`), rotating queries & cities from [queries_india.json](../worker/config/queries_india.json) |
| **Direct ATS Crawler** | [ats_crawler.py](../worker/crawlers/ats_crawler.py) | Fetches Greenhouse, Lever, and Ashby JSON APIs for curated India-hiring companies in [indian_ats_companies.json](../worker/config/indian_ats_companies.json), filtering to India / APAC / Remote-India locations |
| **Unstop Crawler** | [unstop_crawler.py](../worker/crawlers/unstop_crawler.py) | Paginates `unstop.com/api/public/opportunity/search-result` (`jobs` + `internships`), normalizes batch years & fresher eligibility |
| **Telegram Crawler** | [telegram_crawler.py](../worker/crawlers/telegram_crawler.py) | Scrapes `https://t.me/s/<channel>` configured in [telegram_channels.json](../worker/config/telegram_channels.json), respects `CrawlWatermark.lastCursor`, filters referral/course spam, unwraps tracking links (`bit.ly`/`tinyurl`/`lnkd.in`), separates `sourceUrl` (`t.me`) from `applyUrl` |
| **Deterministic Parser** | [deterministic_parser.py](../worker/pipeline/deterministic_parser.py) | Regex extraction of `minYearsExp`/`maxYearsExp`, graduation batches, `LPA` salary ranges, India cities, work mode, experience level (`INTERN`..`STAFF`), canonical tech skills |
| **LLM Enricher** | [llm_enricher.py](../worker/pipeline/llm_enricher.py) | Invoked when core metadata is missing or on `telegram:*` posts; Groq `llama-3.1-8b-instant` -> Gemini Flash-Lite fallback, `tenacity` backoff, capped by `MAX_LLM_ENRICH_PER_RUN` |
| **Deduplication & Embeddings** | [dedup.py](../worker/pipeline/dedup.py), [embedder.py](../worker/pipeline/embedder.py), [runner.py](../worker/pipeline/runner.py), [db.py](../worker/db.py) | SHA-256 `(company\|normalized_role\|city_bucket)` dedup, >30d stale filter, direct ATS URL preference, `gemini-embedding-001` (768-dim) batching, `psycopg3` + `pgvector` upsert |
| **Async Reel Worker** | [reel_worker.py](../worker/reel_worker.py), [Dockerfile](../worker/Dockerfile) | `FOR UPDATE SKIP LOCKED` consumer for `IngestionTask` (`yt-dlp`, caption link crawling, Gemini multimodal extraction, embedding, user lead upsert) |

---

## 4. Database Schema, Backend & Frontend Modules

### A. Database Schema ([schema.prisma](../api/prisma/schema.prisma))
Migrations in [api/prisma/migrations/](../api/prisma/migrations/): `20261204000100_phase3`, `20261204000200_discovery_integrations`, `20261207000100_job_details`, and `20261209000100_python_worker_pgvector` (`CREATE EXTENSION IF NOT EXISTS vector`).

| Model | Purpose & Key Columns |
| --- | --- |
| `User` | Credentials (`email`, `passwordHash`), encrypted BYOK Gemini (`geminiApiKeyEnc`), Telegram pairing (`telegramChatId`, `digestTimeIst`), `extensionTokenHash`. |
| `Session` | Active cookie sessions (`tokenHash`, `userId`, `expiresAt`). |
| `CandidateProfile` | Parsed resume profile + `embedding vector(768)` + `ExperienceLevel` (`INTERN`, `FRESHER`, `JUNIOR`, `MID`, `SENIOR`, `STAFF`, `UNKNOWN`). |
| `JobLead` | Canonical job opportunities (`scopeKey: 'global'` or `userId`), `dedupeKey`, `dedupHash`, `normalizedRole`, `minYearsExp`, `maxYearsExp`, `isIndiaEligible`, `indiaCities`, `salaryMinLpa`, `salaryMaxLpa`, `postedAt`, `lastSeenAt`, `sourceChannel`, `secondarySources`, `embedding vector(768)` with HNSW cosine index. |
| `QueueItem` | Per-user queued/applied/snoozed/skipped match scores, reasons, outreach drafts. |
| `CrawlWatermark` | Incremental `lastCursor` integer per channel (`telegram:<channel>`) to avoid re-processing old Telegram posts. |
| `IngestionTask` | Postgres-backed async task queue (`status: PENDING\|PROCESSING\|COMPLETED\|FAILED`, `payload`, `attempts`, `maxAttempts`, `resultLeadId`, `errorMessage`). |
| `CronRun` / `TelegramUpdate` | Digest run locking and Telegram update idempotency ledger. |

### B. Automated Test Coverage

- **API Unit Tests (`npm run build --prefix api && node --test api/test/*.test.mjs`):**
  - [applyAssistant.test.mjs](../api/test/applyAssistant.test.mjs): fast-path, Gemini -> Groq failover, PII redaction, offline safety net.
  - [cvQuality.test.mjs](../api/test/cvQuality.test.mjs): `verifyTailoredCv` (fabricated company/role/date/education/years & `UNVERIFIED_SKILL`), `checkAtsParseability` & `buildCanonicalLatexPreview` (header traps, LaTeX specials, multicolumn/tabular traps, bullet length, JD keywords), `shouldQueueAsyncExtraction` async routing, `buildCandidateEmbeddingText` / `toPgVectorLiteral`.
  - [discovery.test.mjs](../api/test/discovery.test.mjs), [indiaPreference.test.mjs](../api/test/indiaPreference.test.mjs), [jobDetails.test.mjs](../api/test/jobDetails.test.mjs), [morningQueue.test.mjs](../api/test/morningQueue.test.mjs), [nlSearch.test.mjs](../api/test/nlSearch.test.mjs), [publicPost.test.mjs](../api/test/publicPost.test.mjs).
- **Python Worker Unit Tests (`pytest worker/tests`):**
  - [test_deterministic_parser.py](../worker/tests/test_deterministic_parser.py): regex experience ranges, batch-year fresher mapping, LPA parsing, India city & `STAFF` level mapping.
  - [test_telegram_parser.py](../worker/tests/test_telegram_parser.py): `t.me/s/` HTML parsing, `CrawlWatermark` filtering, spam filtering, `sourceUrl` vs `applyUrl` separation.
  - [test_dedup.py](../worker/tests/test_dedup.py): SHA-256 canonical hash normalization, >30d staleness filter, direct ATS URL preference on merge.

---

## 5. Configuration & Required Secrets Reference

- **Express API (`.env` / Render env, see [.env.example](../.env.example)):**
  - Core: `DATABASE_URL`, `DATABASE_URL_UNPOOLED`, `ENCRYPTION_KEY`, `JWT_SECRET`, `CRON_SECRET`, `CORS_ORIGIN`, `SESSION_CROSS_SITE`, `KEEP_ALIVE_ENABLED`.
  - AI: `GEMINI_API_KEY`, `GEMINI_MODEL`, `GROQ_API_KEY`, `OPENROUTER_API_KEY`, `ENABLE_FREE_POLLINATIONS_FALLBACK`.
  - Bot & Filters: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `RENDER_EXTERNAL_URL`, `INDIA_PREFERENCE_RATIO` (`0.9`).
- **GitHub Actions Secrets ([scheduler.yml](../.github/workflows/scheduler.yml)):**
  - `DATABASE_URL` (PostgreSQL + pgvector connection string for the Python worker)
  - `GROQ_API_KEY` (Primary fast LLM extractor `llama-3.1-8b-instant`)
  - `GEMINI_API_KEY` (Fallback extractor + `gemini-embedding-001` embeddings)
  - `PROXY_URLS` (Optional comma-separated proxies for Glassdoor / rate-limited JobSpy queries)
  - `API_BASE_URL` & `CRON_SECRET` (Used by `morning-digest`)
- **Python Worker Optional Env ([worker/](../worker/)):** `MAX_LLM_ENRICH_PER_RUN` (`400`), `TELEGRAM_JOB_CHANNELS`, `INSTAGRAM_SESSION_ID`.
- **Related Planning Doc:** [FLOATING_APPLY_ASSISTANT_BOT_PLAN.md](./FLOATING_APPLY_ASSISTANT_BOT_PLAN.md).
