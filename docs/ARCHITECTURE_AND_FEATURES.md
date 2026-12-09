# Refill — Architecture, Features, Utilities & Data Crawling Guide

Comprehensive technical reference of how **Refill** (`refill@2.0.0`) works across the backend API (`api/`), web frontend (`web/`), MV3 Chrome Extension (`extension/`), database (`api/prisma/`), and CI/scheduled jobs (`.github/workflows/`), intended as the baseline for planning the next development phase.

---

## 1. System Architecture & Runtime Components

Refill is a TypeScript/Node.js monorepo (`npm` workspaces: `api` and `web`) backed by PostgreSQL (Neon) via Prisma, paired with a React 19 + Vite frontend, a Telegram Bot integration, and an MV3 Chrome Extension.

```mermaid
flowchart TB
  subgraph Clients
    WEB[React SPA - web/src]
    EXT[Chrome Extension MV3 - extension/]
    TG[Telegram Bot Users]
  end

  subgraph Schedulers
    GHA[GitHub Actions scheduler.yml]
    KA[GitHub Actions keepalive.yml + In-process startKeepAlive]
  end

  subgraph API [Express API - api/src/index.ts]
    AUTH[/api/auth - Scrypt + Cookie Sessions/]
    WORK[/api/workspace - Profile, Leads, CV, Bot/]
    DISC[/api/discovery & /api/discovery/search/]
    EXTAPI[/api/extension/profile & /answer-question/]
    CRON[/api/cron/* - HMAC X-Cron-Secret/]
    TGR[/api/telegram/webhook & Long Polling/]
  end

  subgraph Crawling [Job & Post Crawlers]
    IN[India Boards: Naukri, Indeed IN, Unstop, Internshala, TimesJobs]
    ATS[ATS & Remote: Greenhouse, Lever, Ashby, Himalayas, Remotive, Jobicy]
    SOC[Post Reader: yt-dlp, oEmbed, Embed HTML, Bio Link Crawl, DuckDuckGo]
  end

  subgraph AI [Dual-Model AI Layer]
    GEM[Primary: Gemini 3.5 Flash Lite -> 3.1 Flash Lite]
    SEC[Secondary Fallback: Groq Llama 3.1 8B / OpenRouter / Pollinations]
    LOC[Deterministic Fast-Path & Local Resume Synthesizer]
  end

  DB[(PostgreSQL / Neon via Prisma)]

  WEB --> AUTH & WORK & DISC
  EXT --> EXTAPI
  TG <--> TGR
  GHA --> CRON
  KA --> API
  WORK & DISC & TGR & CRON --> Crawling
  WORK & EXTAPI & TGR --> AI
  API <--> DB
```

---

## 2. How the Application Works (End-to-End Flows)

### A. Authentication, Session & Security Model
1. **Password & Cookie Sessions ([auth.ts](file:///C:/Me/Referfill/api/src/routes/auth.ts)):**
   - Passwords are hashed using Node's `crypto.scrypt` with a 16-byte random salt and verified with `timingSafeEqual`.
   - Sessions store a SHA-256 hash of a 32-byte random hex token in PostgreSQL (`Session` table) and issue an `HttpOnly` cookie (`refill_session`, 7-day lifetime, `sameSite: 'none'` when `SESSION_CROSS_SITE=true`).
2. **Origin & CSRF Guard ([index.ts](file:///C:/Me/Referfill/api/src/index.ts#L36-L45)):**
   - Mutating requests (`POST`/`PUT`/`PATCH`/`DELETE`) to `/api/auth/*` and `/api/workspace/*` require `X-Refill-Request: 1` and an `Origin` matching `CORS_ORIGIN`.
3. **BYOK Secret Encryption ([crypto.ts](file:///C:/Me/Referfill/api/src/lib/crypto.ts)):**
   - Personal Gemini API keys entered in **Integrations** are encrypted at rest with `AES-256-GCM` using `ENCRYPTION_KEY` (`base64(iv):base64(tag):base64(ciphertext)`), falling back to server `env.GEMINI_API_KEY` if unset.
4. **Extension Bearer Tokens ([integrations.ts](file:///C:/Me/Referfill/api/src/routes/integrations.ts#L82-L126)):**
   - Generates a 64-hex token stored as SHA-256 (`User.extensionTokenHash`). Only Chrome extension origins (`chrome-extension://*`) are allowed via CORS on `/api/extension/*`.
5. **Dual-Mode Telegram Transport ([lib/telegram.ts](file:///C:/Me/Referfill/api/src/lib/telegram.ts), [routes/telegram.ts](file:///C:/Me/Referfill/api/src/routes/telegram.ts)):**
   - In production (`RENDER_EXTERNAL_URL` or `TELEGRAM_WEBHOOK_URL` set), automatically registers an HTTPS webhook with an HMAC-SHA256 deterministic or explicit `X-Telegram-Bot-Api-Secret-Token` and returns HTTP `200` immediately while processing messages asynchronously to avoid Telegram retry storms.
   - Locally (when `TELEGRAM_POLLING` is enabled and no webhook origin is set), clears webhooks (`deleteWebhook`) and runs `getUpdates` long polling.

### B. Candidate Onboarding & Queue Matching
1. **Resume Upload / Parse (`POST /api/workspace/profile` in [workspace.ts](file:///C:/Me/Referfill/api/src/routes/workspace.ts#L54-L65)):**
   - Accepts PDF (`inlineData`), DOCX (`word/document.xml` extracted via `yauzl` + `saxes` with XXE `doctype` rejection), UTF-8 TXT ([uploads.ts](file:///C:/Me/Referfill/api/src/lib/uploads.ts)), or raw text (`<= 4 MB` / `<= 100k` chars).
   - Gemini extracts structured `candidateSchema` fields (`fullName`, `email`, `phone`, `location`, links, `experienceLevel`, `yearsOfExperience`, `targetRoles`, `skills`, `workModes`, `projects`, `rawResumeText`).
   - Triggers `syncUserQueue(userId)`.
2. **Two-Stage Scoring & Queue Building ([matching.ts](file:///C:/Me/Referfill/api/src/lib/matching.ts), [aiMatching.ts](file:///C:/Me/Referfill/api/src/lib/aiMatching.ts), [queue.ts](file:///C:/Me/Referfill/api/src/lib/queue.ts)):**
   - **Deterministic `rank()` (0–100):** Skills (`50 pts`, exact + adjacent tech aliases like `react <-> next`), Role alignment (`30 pts` + domain relevance gate capping unrelated roles like Sales/DevOps at `<= 42%`), Experience (`20 pts`), Work-mode penalty (`-15`).
   - **Batched AI Refinement (`aiRankJobs`):** Sends top shortlisted candidates (`score >= 35` + user-saved leads, max `12` per batch) to Gemini for evidence-backed scoring (`45%` stack/projects, `30%` role alignment, `15%` experience, `10%` work mode/location). Falls back cleanly to deterministic scores on error.
   - **90% India Curation Filter (`selectIndiaPreferredMix`):** Removes `FOREIGN`-only global listings (unless candidate profile targets a foreign location) and balances curated queue additions to up to `90%` India jobs (`INDIA_PREFERENCE_RATIO=0.9`), cleaning out any previously queued foreign-only rows on refresh.
3. **Morning Queue Selection ([morningQueue.ts](file:///C:/Me/Referfill/api/src/lib/morningQueue.ts)):**
   - Keeps all non-expired user-owned leads (`ownerId === userId`) regardless of score + up to **6** curated open matches (`matchScore >= 50`, `status = QUEUED`).

### C. Social / Reel Capture & Separate Apply-URL Mapping
1. **Capture Entry Points:** Web **Add lead** (`POST /api/workspace/leads`), **Re-extract AI** (`POST /api/workspace/leads/:id/reextract`), or Telegram forwarded links/text/MP4/images ([capture.ts](file:///C:/Me/Referfill/api/src/lib/capture.ts)).
2. **Content Expansion (`expandSourceContent` -> `fetchPublicPostContent` in [publicPost.ts](file:///C:/Me/Referfill/api/src/lib/publicPost.ts)):**
   - Canonicalizes IG tracking parameters (`igsh`, `igshid`, `lqvp`, `/reels/` -> `/reel/`), enforces `isSafePublicUrl` (blocking private/loopback/metadata IPs), loads Node's OS CA certificates (`ensureSystemTrustStore`), and runs an extraction waterfall:
     1) Instagram `/api/v1/oembed/`
     2) Neutral-header & browser-header HTML/embed scraping (`/embed/captioned/` for Instagram, widget HTML for `t.me`, OpenGraph + JSON-LD + `video_versions`)
     3) `yt-dlp` subprocess (`python -c` with optional `truststore` and `INSTAGRAM_SESSION_ID`) downloading caption + short video (`<= 12 MB` `ftyp` MP4) as inline media for Gemini
     4) `crawlExternalCaptionUrls`: unwraps `l.instagram.com/?u=` and crawls linked bio/Linktree pages + extracts `<a href>` anchor links
   - If direct expansion finds nothing, falls back to Gemini `url_context` (`extractFromUrl` in [gemini.ts](file:///C:/Me/Referfill/api/src/lib/gemini.ts#L343-L407)), and if AI is offline/quota-limited, uses `fallbackLeadFromSource`.
3. **Strict `applyUrl` vs `sourceUrl` Separation (`resolveApplyUrl`):**
   - `isSocialPostUrl` / `isSharedPostUrl` block Instagram, Telegram, LinkedIn feed/posts (`/posts/`, `/feed/`, `/pulse/`), X/Twitter, Facebook, YouTube, TikTok, and Reddit URLs from entering `applyUrl` (while allowing `linkedin.com/jobs/...` and ATS/career portals).
   - Missing `applyUrl` waterfall: checks caption/crawled bio links (`pickBestExternalApplyUrl`) -> matches `OPEN` company/role in DB -> queries DuckDuckGo HTML (`searchApplyUrlCandidates`) -> asks Gemini to pick a verified ATS/career link without fabricating URLs.
   - `jobDetails.ts` sanitizes legacy social `applyUrl`s on read and exposes `sharedContent` for the UI **Shared post** / **Shared content** actions.

### D. Dual-Model Form Application Assistant Bot
Implemented across **three entry points** sharing `answerApplicationQuestion` ([applyAssistant.ts](file:///C:/Me/Referfill/api/src/lib/applyAssistant.ts)):
- **Web Floating Widget (`ApplyBotWidget.tsx`):** Bottom-right drawer in signed-in workspaces allowing role context selection, tone (`Concise`, `STAR`, `Technical`), character limit, and 1-click copy.
- **Chrome Extension MV3 (`extension/`):** Isolated Shadow DOM widget on Greenhouse, Lever, Ashby, Workday, Naukri, Indeed India, Internshala, Unstop, Wellfound, and Google Forms (`content.js` scans form fields & injects approved text safely; `background.js` proxies `/api/extension/answer-question`).
- **Telegram (`/ask <question>`):** Replies directly inside the user's linked Telegram chat.
- **Execution & Failover Order:**
  1. **Deterministic Fast-Path (`profile-direct`):** Identity, URLs, city, and total years of experience answered directly with `0` API calls.
  2. **Model 1 — Gemini (`gemini-3.5-flash-lite` -> `gemini-3.1-flash-lite`):** Structured JSON output grounded in `CandidateProfile` + matched `JobLead`.
  3. **Model 2 — Lightweight Free Fallback ([lightweightLlm.ts](file:///C:/Me/Referfill/api/src/lib/lightweightLlm.ts)):** Invoked on any Gemini failure (unconfigured, quota `429`, location `400`, `5xx`), trying `FALLBACK_LLM_URL` -> **Groq `llama-3.1-8b-instant`** (`GROQ_API_KEY`) -> **OpenRouter `meta-llama/llama-3.1-8b-instruct:free`** (`OPENROUTER_API_KEY`) -> **Pollinations `openai-fast`** (`ENABLE_FREE_POLLINATIONS_FALLBACK=true`, with email/phone scrubbed via `redactContactPii`).
  4. **Local Safety Net (`resume-local`):** Synthesizes an editable template grounded in resume skills/projects and flags unverified facts (`missingFacts` / `confidence: 'NEEDS_INPUT'`).

### E. Tailored CV & LaTeX Builder
- `POST /api/workspace/cv` ([workspace.ts](file:///C:/Me/Referfill/api/src/routes/workspace.ts#L149-L194)) strips placeholders/nulls from the candidate profile, attaches optional target job details, and prompts Gemini to return tailored plain-text + structured CV JSON plus `changelog` (`added`, `modified`, `omitted`) and optional `suggestions`.
- Frontend [CvBuilder.tsx](file:///C:/Me/Referfill/web/src/CvBuilder.tsx) + [cvTemplates.ts](file:///C:/Me/Referfill/web/src/cvTemplates.ts) renders live ATS previews and generates downloadable/printable `.tex` (`classic`, `acm`, `modern` templates) and `.txt` outputs.

---

## 3. Where Data Crawling Happens (Sources, Endpoints & Schedules)

### A. Ingestion Triggers & Cadence

| Trigger | Schedule / Condition | Entry Point | Scope |
| --- | --- | --- | --- |
| **Full Nightly Crawl** | Daily `30 17 * * *` UTC (`23:00 IST`) via [scheduler.yml](file:///C:/Me/Referfill/.github/workflows/scheduler.yml) | `POST /api/cron/nightly-crawl` ([cron.ts](file:///C:/Me/Referfill/api/src/routes/cron.ts)) | Crawls all enabled `boards()` (`indiaBoards()` + Greenhouse + Lever + Ashby + Himalayas + Remotive), runs `verifyLinks()`, updates queues/drafts via `prepareQueues()`, prunes 7-day-old `TelegramUpdate` rows. |
| **Frequent India Board Refresh** | Every 6h (`20 5,11,23 * * *` UTC + nightly run) via [scheduler.yml](file:///C:/Me/Referfill/.github/workflows/scheduler.yml) | `POST /api/cron/fresh-crawl` ([cron.ts](file:///C:/Me/Referfill/api/src/routes/cron.ts#L62-L65)) | Runs `refreshFreshIndiaBoards()` across fast-updating India job sites (Naukri, Indeed India, Unstop, Internshala, TimesJobs, Jobicy India). |
| **Auto Stale-Feed Refresh** | Background trigger when `GET /api/discovery` runs and newest India scrape > `4h` old (10m cooldown) | `maybeRefreshStaleIndiaBoards()` ([discovery.ts](file:///C:/Me/Referfill/api/src/lib/discovery.ts#L106-L132)) | Refreshes `indiaBoards()` asynchronously without blocking the user's request. |
| **Live On-Demand Web Crawl** | When **Open roles** search (`POST /api/discovery/search`) finds no DB match or user clicks **Crawl web too** (`forceWeb: true`) | `crawlWebJobs()` ([nlSearch.ts](file:///C:/Me/Referfill/api/src/lib/nlSearch.ts#L597-L625)) | Queries live India boards + Himalayas + Jobicy + Remotive + optional Gemini web search in parallel, applying the 90/10 India preference mix. |
| **Morning Digest Dispatch** | Every 15m (`30 3 * * *`, `0,15,45 * * * *`, & `30 0-2,4-16,18-23 * * *`) via [scheduler.yml](file:///C:/Me/Referfill/.github/workflows/scheduler.yml) | `POST /api/cron/morning-digest` -> `digests()` | Sends top 3 queued roles via Telegram after a user's `digestTimeIst` (IST). |
| **Keep-Alive Pings** | Every 12m via [keepalive.yml](file:///C:/Me/Referfill/.github/workflows/keepalive.yml) & every 14m in-process `startKeepAlive()` | `GET /healthz` ([index.ts](file:///C:/Me/Referfill/api/src/index.ts#L92-L108)) | Prevents Render free-tier 15-minute inactivity sleep. |

### B. Job Board & Social Source Registry

| Source (`attribution` / `boardKey`) | Module | Protocol / URLs Used | Filtering & Freshness Behavior |
| --- | --- | --- | --- |
| **Naukri** (`naukri`) | [indiaBoards.ts](file:///C:/Me/Referfill/api/src/scrapers/indiaBoards.ts#L148-L201) | `GET naukri.com/jobapi/v3/search?...&location=india&sort=f`; on HTTP 403/429/503 or challenge, falls back to DuckDuckGo HTML / Bing RSS (`site:naukri.com/job-listings`) via [boardHelpers.ts](file:///C:/Me/Referfill/api/src/scrapers/boardHelpers.ts). | Sorted by freshness (`sort=f`), iterates `INDIA_JOB_QUERIES` (`software engineer`, `react developer`, `backend developer`, `full stack developer`, `data analyst`). |
| **Indeed India** (`indeed-india`) | [indiaBoards.ts](file:///C:/Me/Referfill/api/src/scrapers/indiaBoards.ts#L203-L239) | `GET in.indeed.com/rss?q=...&l=India&sort=date&fromage=7`; indexed search fallback (`site:in.indeed.com/viewjob OR site:in.indeed.com/jobs`) if challenged. | Last 7 days, sorted by date (`sort=date`). |
| **Unstop** (`unstop`) | [indiaBoards.ts](file:///C:/Me/Referfill/api/src/scrapers/indiaBoards.ts#L241-L320) | `GET unstop.com/api/public/opportunity/search-result?opportunity=jobs&per_page=20&oppstatus=open` & `opportunity=internships`. | Unauthenticated JSON REST API; drops expired `end_date` listings. |
| **Internshala** (`internshala`) | [indiaBoards.ts](file:///C:/Me/Referfill/api/src/scrapers/indiaBoards.ts#L322-L387) | `GET internshala.com/jobs/` & `/internships/` (plus `/jobs/keywords-<slug>/` during live search). | Parses server-rendered `.individual_internship` blocks (no headless browser required). |
| **TimesJobs** (`timesjobs`) | [indiaBoards.ts](file:///C:/Me/Referfill/api/src/scrapers/indiaBoards.ts#L389-L433) | `GET timesjobs.com/candidate/job-search.html?txtKeywords=...&txtLocation=India&sequence=1&startPage=1`. | Parses server-rendered `li.job-bx` blocks. |
| **Jobicy India** (`jobicy-india`) | [remote.ts](file:///C:/Me/Referfill/api/src/scrapers/remote.ts#L18-L32) / [nlSearch.ts](file:///C:/Me/Referfill/api/src/lib/nlSearch.ts) | `GET jobicy.com/api/v2/remote-jobs?count=40&geo=india` | India-filtered remote tech roles. |
| **Himalayas** (`himalayas`) | [remote.ts](file:///C:/Me/Referfill/api/src/scrapers/remote.ts#L3-L10) | `GET himalayas.app/jobs/api/search?country=IN&sort=recent&page=1` | Keeps non-expired `India`/`IN`/`Worldwide`; live status rechecked in `verifyLinks()`. |
| **Remotive** (`remotive`) | [remote.ts](file:///C:/Me/Referfill/api/src/scrapers/remote.ts#L11-L17) | `GET remotive.com/api/remote-jobs` | Keeps `India`/`Worldwide`/`Anywhere` excluding explicit exclusion restrictions. |
| **Greenhouse** (`greenhouse/<slug>`) | [ats.ts](file:///C:/Me/Referfill/api/src/scrapers/ats.ts#L3-L9) | `GET boards-api.greenhouse.io/v1/boards/{company}/jobs?content=true` | Default slugs `groww,gitlab`; foreign-only locations dropped on `refreshBoard()`. |
| **Lever** (`lever/<slug>`) | [ats.ts](file:///C:/Me/Referfill/api/src/scrapers/ats.ts#L10-L16) | `GET api.lever.co/v0/postings/{company}?mode=json` | Default slug `meesho`; salary range & workplace mode preserved. |
| **Ashby** (`ashby/<slug>`) | [ats.ts](file:///C:/Me/Referfill/api/src/scrapers/ats.ts#L17-L23) | `GET api.ashbyhq.com/posting-api/job-board/{company}?includeCompensation=true` | Default slugs `linear,perplexity`; unlisted jobs excluded; foreign-only roles filtered out during ingestion. |
| **Arbeitnow** (live search only) | [nlSearch.ts](file:///C:/Me/Referfill/api/src/lib/nlSearch.ts#L486-L522) | `GET arbeitnow.com/api/job-board-api` | Enabled only when the search query explicitly requests a non-India location (e.g., Europe/Germany). |
| **Social Posts & Apply Links** | [publicPost.ts](file:///C:/Me/Referfill/api/src/lib/publicPost.ts) | IG oEmbed, `/embed/captioned/`, `yt-dlp`, Telegram `t.me`, bio pages, `html.duckduckgo.com/html/` | SSRF-checked via `isSafePublicUrl`; 6-hop redirect validation. |

### C. Region Preference (`INDIA_PREFERENCE_RATIO = 0.9`)
- **Classifier (`classifyJobRegion` in [indiaPreference.ts](file:///C:/Me/Referfill/api/src/lib/indiaPreference.ts)):** Classifies each role into `INDIA`, `GLOBAL_ELIGIBLE`, or `FOREIGN` using city/hub names (`Bengaluru`, `Mumbai`, `Delhi NCR`, `Gurugram`, `Noida`, `Hyderabad`, `Pune`, `Chennai`, etc.), India boards/hosts, `INR`/`LPA`/`IST`, `, IN` (disambiguating US `"Indianapolis, IN"`), and exclusion phrases (`"Worldwide excluding India"`, `"US only"`).
- **Balancing (`selectIndiaPreferredMix`):** Applied in:
  1. `refreshBoard` ([discovery.ts](file:///C:/Me/Referfill/api/src/lib/discovery.ts)) — drops `FOREIGN`-only rows on ingestion and caps global remote rows per board.
  2. `GET /api/discovery` ([index.ts](file:///C:/Me/Referfill/api/src/index.ts)) — orders newest scrapes first (`scrapedAt desc, createdAt desc`) and interleaves ~9 India items per 1 global remote item (`<= 10%` non-India).
  3. `GET /api/workspace/leads`, `syncUserQueue`, `prepareQueues` ([workspace.ts](file:///C:/Me/Referfill/api/src/routes/workspace.ts), [queue.ts](file:///C:/Me/Referfill/api/src/lib/queue.ts)) — filters out stale `FOREIGN` curated rows and preserves 90/10 mix unless user's `profile.location` targets a foreign region.
  4. `rankCandidates` ([nlSearch.ts](file:///C:/Me/Referfill/api/src/lib/nlSearch.ts)) — maintains 90% India preference on general queries while honoring explicit foreign location queries (e.g., `"Berlin"`).

---

## 4. Complete Inventory of Modules, Database Tables & UI Views

### A. Database Schema ([schema.prisma](file:///C:/Me/Referfill/api/prisma/schema.prisma))
Migrations in `api/prisma/migrations/`: `20261204000100_phase3`, `20261204000200_discovery_integrations`, `20261207000100_job_details`.

| Model | Purpose & Key Columns |
| --- | --- |
| `User` | Account credentials (`email`, `passwordHash`), BYOK Gemini (`geminiApiKeyEnc`, `geminiKeyLast4`), Telegram pairing (`telegramChatId`, `telegramLinkCode`, `digestEnabled`, `digestTimeIst`, `lastDigestDay`), and extension bearer hash (`extensionTokenHash`). |
| `Session` | Active cookie sessions (`tokenHash`, `userId`, `expiresAt`). |
| `CandidateProfile` | Parsed candidate attributes (`fullName`, `email`, `phone`, `location`, `linkedinUrl`, `githubUrl`, `portfolioUrl`, `experienceLevel`, `yearsOfExperience`, `targetRoles`, `skills`, `workModes`, `rawResumeText`, `resumeFileName`, `parsedJson`). |
| `JobLead` | Global curated jobs (`ownerId: null`, `scopeKey: 'global'`) and user-captured social/manual leads (`ownerId: userId`, `scopeKey: userId`), deduplicated via unique `(scopeKey, dedupeKey)` SHA-256 hash (`leadKey.ts`), tracking `sourceType`, `boardKey`, `attribution`, `sourceUrl`, `applyUrl`, `rawSourceText`, `linkStatus` (`OPEN`/`EXPIRED`/`UNKNOWN`), `scrapedAt`, `lastVerifiedAt`. |
| `QueueItem` | Per-user pipeline link between `User` and `JobLead` storing `matchScore`, `matchReason`, `status` (`QUEUED`, `APPLIED`, `SKIPPED`, `SNOOZED`), `snoozedUntil`, `appliedAt`, `coldEmailSubject`, `coldEmailBody`, `referralDmBody`. |
| `CronRun` | Advisory concurrency lock (`runningKey` unique per `NIGHTLY_CRAWL` / `MORNING_DIGEST`), run counters (`itemsProcessed`, `itemsCreated`), and `errorSummary`. |
| `TelegramUpdate` | Idempotency ledger (`id`, `claimedAt`, `completed`, `replyText`) preventing duplicate Telegram processing across retries. |

### B. Backend Routes & Utilities (`api/src/`)
- **Entry & Config:** [index.ts](file:///C:/Me/Referfill/api/src/index.ts), [env.ts](file:///C:/Me/Referfill/api/src/config/env.ts), [cronAuth.ts](file:///C:/Me/Referfill/api/src/middleware/cronAuth.ts), [errorHandler.ts](file:///C:/Me/Referfill/api/src/middleware/errorHandler.ts), [prisma.ts](file:///C:/Me/Referfill/api/src/lib/prisma.ts)
- **Routes:** [auth.ts](file:///C:/Me/Referfill/api/src/routes/auth.ts), [workspace.ts](file:///C:/Me/Referfill/api/src/routes/workspace.ts), [integrations.ts](file:///C:/Me/Referfill/api/src/routes/integrations.ts), [telegram.ts](file:///C:/Me/Referfill/api/src/routes/telegram.ts), [cron.ts](file:///C:/Me/Referfill/api/src/routes/cron.ts), [health.ts](file:///C:/Me/Referfill/api/src/routes/health.ts)
- **Core Libraries:**
  - AI & Extraction: [gemini.ts](file:///C:/Me/Referfill/api/src/lib/gemini.ts), [lightweightLlm.ts](file:///C:/Me/Referfill/api/src/lib/lightweightLlm.ts), [applyAssistant.ts](file:///C:/Me/Referfill/api/src/lib/applyAssistant.ts), [llmJson.ts](file:///C:/Me/Referfill/api/src/lib/llmJson.ts), [capture.ts](file:///C:/Me/Referfill/api/src/lib/capture.ts), [publicPost.ts](file:///C:/Me/Referfill/api/src/lib/publicPost.ts)
  - Discovery, Search & Matching: [discovery.ts](file:///C:/Me/Referfill/api/src/lib/discovery.ts), [indiaPreference.ts](file:///C:/Me/Referfill/api/src/lib/indiaPreference.ts), [nlSearch.ts](file:///C:/Me/Referfill/api/src/lib/nlSearch.ts), [matching.ts](file:///C:/Me/Referfill/api/src/lib/matching.ts), [aiMatching.ts](file:///C:/Me/Referfill/api/src/lib/aiMatching.ts), [queue.ts](file:///C:/Me/Referfill/api/src/lib/queue.ts), [morningQueue.ts](file:///C:/Me/Referfill/api/src/lib/morningQueue.ts), [jobDetails.ts](file:///C:/Me/Referfill/api/src/lib/jobDetails.ts)
  - Utilities: [crypto.ts](file:///C:/Me/Referfill/api/src/lib/crypto.ts), [leadKey.ts](file:///C:/Me/Referfill/api/src/lib/leadKey.ts), [uploads.ts](file:///C:/Me/Referfill/api/src/lib/uploads.ts), [lib/telegram.ts](file:///C:/Me/Referfill/api/src/lib/telegram.ts)
- **Scrapers:** [shared.ts](file:///C:/Me/Referfill/api/src/scrapers/shared.ts), [boardHelpers.ts](file:///C:/Me/Referfill/api/src/scrapers/boardHelpers.ts), [ats.ts](file:///C:/Me/Referfill/api/src/scrapers/ats.ts), [remote.ts](file:///C:/Me/Referfill/api/src/scrapers/remote.ts), [indiaBoards.ts](file:///C:/Me/Referfill/api/src/scrapers/indiaBoards.ts)

### C. Web Frontend (`web/src/`)

| View / Component | Hash Routes | Key Functionality |
| --- | --- | --- |
| **Landing & Guest Demo** ([App.tsx](file:///C:/Me/Referfill/web/src/App.tsx), [demo.ts](file:///C:/Me/Referfill/web/src/demo.ts)) | `#`, `#queue`, `#leads`, `#applied`, `#profile`, `#integrations` | Interactive 6-job sample workspace persisted in `localStorage` with dark/light theme toggle, cards grid, detail modal, and dynamic SEO ([seo.ts](file:///C:/Me/Referfill/web/src/lib/seo.ts)). |
| **Navigation** ([WorkspaceNav.tsx](file:///C:/Me/Referfill/web/src/WorkspaceNav.tsx)) | Shared across Demo & Account | Tabs: **Queue**, **Leads**, **Applied**, **Social leads** (signed-in), **Profile & Resume**, **Integrations**, **Open roles** (`#discover`). |
| **Personal Workspace** ([Personal.tsx](file:///C:/Me/Referfill/web/src/Personal.tsx), [profile.css](file:///C:/Me/Referfill/web/src/profile.css)) | `#account/queue`, `#account/leads`, `#account/applied`, `#account/social`, `#account/profile`, `#account/integrations` | Login/Register, Resume upload & structured profile editor, Refresh matches, Add lead capture dialog, hosts floating **Apply Bot**. |
| **Leads / Queue / Discovery Views** ([LiveLeads.tsx](file:///C:/Me/Referfill/web/src/LiveLeads.tsx), [JobFacts.tsx](file:///C:/Me/Referfill/web/src/JobFacts.tsx)) | Queue, Leads, Applied, Social, Open roles | Unified `.personal-leads` card grid (matched skills highlighted), filters (`Status`/`Source`/`Work mode`/`Experience`), natural-language search (`#discover`), **Shared post** / **Shared content** vs verified **Apply** actions, and `LeadDetailView` modal (`Details`, Outreach tabs, `Re-extract AI`, `Skip`, `Snooze 24h`, `Mark applied`). |
| **Tailored CV Builder** ([CvBuilder.tsx](file:///C:/Me/Referfill/web/src/CvBuilder.tsx), [cvTemplates.ts](file:///C:/Me/Referfill/web/src/cvTemplates.ts)) | Embedded on cards, details, & profile | Generates tailored ATS CV, changelog & suggestions, interactive preview, plain-text editor, and LaTeX (`classic`, `acm`, `modern`) export/print. |
| **Floating Apply Bot** ([ApplyBotWidget.tsx](file:///C:/Me/Referfill/web/src/ApplyBotWidget.tsx)) | Fixed bottom-right in workspace | Sends form questions + optional role context + tone + char cap to `POST /api/workspace/answer-question`, displaying model attribution (`Gemini` vs `Fallback`) and `missingFacts`. |
| **Integrations** ([Connections.tsx](file:///C:/Me/Referfill/web/src/Connections.tsx)) | `#account/integrations` | Encrypted Gemini key management, Telegram 6-digit linking & webhook claim/retire, Extension pairing string generator, IST digest scheduler. |
| **Shared UI Primitives** | — | [api.ts](file:///C:/Me/Referfill/web/src/lib/api.ts), [Dialog.tsx](file:///C:/Me/Referfill/web/src/Dialog.tsx), [Toast.tsx](file:///C:/Me/Referfill/web/src/Toast.tsx) (`popover="manual"` host), [index.css](file:///C:/Me/Referfill/web/src/index.css). |

### D. Chrome Extension (`extension/`)
- [manifest.json](file:///C:/Me/Referfill/extension/manifest.json), [background.js](file:///C:/Me/Referfill/extension/background.js), [content.js](file:///C:/Me/Referfill/extension/content.js), [popup.html](file:///C:/Me/Referfill/extension/popup.html), [popup.js](file:///C:/Me/Referfill/extension/popup.js).
- Runs on Greenhouse, Lever, Ashby, Workday, Naukri, Indeed India, Internshala, Unstop, Wellfound, and Google Forms (`Shadow DOM` floating assistant + React/Vue/Angular native setter contact/question filler).

---

## 5. Configuration Reference ([env.ts](file:///C:/Me/Referfill/api/src/config/env.ts) & [.env.example](file:///C:/Me/Referfill/.env.example))

- **Core:** `PORT` (`4000`), `NODE_ENV`, `DATABASE_URL`, `DATABASE_URL_UNPOOLED`, `CORS_ORIGIN`, `SESSION_CROSS_SITE`, `JWT_SECRET`, `ENCRYPTION_KEY`, `CRON_SECRET`, `KEEP_ALIVE_ENABLED` (`true`).
- **AI Primary & Fallback:** `GEMINI_MODEL` (`gemini-3.5-flash-lite`), `GEMINI_API_KEY`, `GROQ_API_KEY`, `GROQ_MODEL` (`llama-3.1-8b-instant`), `OPENROUTER_API_KEY`, `OPENROUTER_MODEL` (`meta-llama/llama-3.1-8b-instruct:free`), `FALLBACK_LLM_URL`, `FALLBACK_LLM_API_KEY`, `FALLBACK_LLM_MODEL`, `ENABLE_FREE_POLLINATIONS_FALLBACK` (`true`).
- **Job Ingestion Flags:** `ENABLE_GREENHOUSE`, `ENABLE_LEVER`, `ENABLE_ASHBY`, `ENABLE_HIMALAYAS`, `ENABLE_REMOTIVE`, `ENABLE_NAUKRI`, `ENABLE_INDEED`, `ENABLE_UNSTOP`, `ENABLE_INTERNSHALA`, `ENABLE_TIMESJOBS`, `ENABLE_JOBICY`, `INDIA_PREFERENCE_RATIO` (`0.9`), `INDIA_JOB_QUERIES`, `GREENHOUSE_SLUGS` (`groww,gitlab`), `LEVER_SLUGS` (`meesho`), `ASHBY_SLUGS` (`linear,perplexity`).
- **Telegram / Social:** `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME`, `TELEGRAM_WEBHOOK_SECRET`, `TELEGRAM_WEBHOOK_URL`, `RENDER_EXTERNAL_URL`, `TELEGRAM_POLLING`, `INSTAGRAM_SESSION_ID`.

---

## 6. Automated Test Coverage (`api/test/`)

Run via `npm run build --prefix api && node --test api/test/*.test.mjs`:
- [applyAssistant.test.mjs](file:///C:/Me/Referfill/api/test/applyAssistant.test.mjs): deterministic profile fast-path, Gemini -> Groq failover, PII scrubbing on unauthenticated fallback, `resume-local` offline safety net.
- [discovery.test.mjs](file:///C:/Me/Referfill/api/test/discovery.test.mjs): `leadKey` dedupe normalization, Ashby, Himalayas, Remotive filters.
- [indiaPreference.test.mjs](file:///C:/Me/Referfill/api/test/indiaPreference.test.mjs): `classifyJobRegion`, `selectIndiaPreferredMix` (90/10 math), Naukri JSON + 403 indexed fallback, Indeed RSS, Unstop JSON, Internshala HTML, TimesJobs HTML, Jobicy India.
- [jobDetails.test.mjs](file:///C:/Me/Referfill/api/test/jobDetails.test.mjs): HTML entity decoding, compensation/experience extraction, `rank()` score calibration, `aiRankJobs` batching & fallback.
- [morningQueue.test.mjs](file:///C:/Me/Referfill/api/test/morningQueue.test.mjs): `morningSelection` 6-curated limit + `eligibleQueueItems` Prisma predicate + `effectiveWebhookOrigin`/`effectiveWebhookSecret`.
- [nlSearch.test.mjs](file:///C:/Me/Referfill/api/test/nlSearch.test.mjs): `parseNaturalQuery`, `scoreSearchMatch`, DB-first vs web-crawl fallback, 90% India default preference vs explicit foreign search.
- [publicPost.test.mjs](file:///C:/Me/Referfill/api/test/publicPost.test.mjs): `isSafePublicUrl` SSRF blocking, Instagram HTML/JSON/yt-dlp/oEmbed parsing, `extractFromUrl` fallback, `isSharedPostUrl`, `pickBestExternalApplyUrl`, `parseDuckDuckGoResults`, `resolveApplyUrl`, social `applyUrl` sanitization in `jobDetails`.

---

## 7. Next-Phase Planning Baseline (Current Constraints & Opportunities)

1. **Candidate Screening Defaults Schema:** Adding `noticePeriodDays`, `currentCtc`, `expectedCtc`, `workAuthorization`, `willingToRelocate`, and a `ScreeningAnswer` memory table (see [FLOATING_APPLY_ASSISTANT_BOT_PLAN.md](file:///C:/Me/Referfill/docs/FLOATING_APPLY_ASSISTANT_BOT_PLAN.md)) eliminates `missingFacts` prompts on form questions without schema workarounds. *(Note: Neon pooled URLs can hit advisory-lock timeouts `P1002` during `prisma migrate deploy` — prefer direct `DATABASE_URL_UNPOOLED` for migrations or dedicated pre-deploy migration steps.)*
2. **Global LLM Fallback Coverage:** Right now `lightweightLlm.ts` powers the Apply Assistant Bot; extending the same secondary fallback pattern to `aiMatching.ts`, `capture.ts`, and `workspace.ts /cv` can provide resilience if Gemini quotas exhaust workspace-wide.
3. **Datacenter IP Resilience for Job Crawling:** Cloud hosts like Render often receive 403/bot-gates on direct Naukri JSON and Indeed RSS requests (hence the current DuckDuckGo/Bing indexed fallbacks in `boardHelpers.ts`). Future phases could integrate official job aggregator APIs (e.g., Adzuna IN, SerpAPI/Google Jobs, Jooble) or user-configured API keys cleanly behind feature flags.
4. **Application Tracking Metadata:** Now that the **Applied** tab exists (`QueueItem.appliedAt` & `status = 'APPLIED'`), next-phase features can track interview stages, follow-up reminders, referral status, and notes per `QueueItem`.
5. **Frontend / E2E Testing:** Currently `web/` and `extension/` only run TypeScript compilation (`tsc -b`), Vite builds, and `node --check`. Adding Vitest/Playwright tests for `LiveLeads`, `ApplyBotWidget`, `CvBuilder`, and extension DOM scanning would close testing gaps before major refactors.
