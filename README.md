# Refill

> **Turn saved hiring Reels and ATS boards into a 60-second morning application queue.**

Refill is a clean-slate, production-grade **Social-to-Application Job Workspace** built around a high-signal **1-Click Morning Action Queue** instead of risky blind auto-applying.

## Architecture Overview

- **`/web`** — React + Vite + TypeScript + Tailwind CSS + Lucide Icons (deployable to Vercel / Cloudflare Pages)
- **`/api`** — Node.js + Express + TypeScript + Prisma (PostgreSQL) + Zod
- **`/extension`** — Minimal Manifest V3 Chrome Extension (Greenhouse, Lever, Ashby click-to-autofill)
- **`/.github/workflows/scheduler.yml`** — GitHub Actions Cron (11:00 PM IST crawl + 9:00 AM IST digest)

## Core Security & Reliability Guarantees

- **Zero SMTP / Gmail App Passwords:** Uses 1-click Gmail Compose deep links (`https://mail.google.com/mail/?view=cm&...`) and copyable referral drafts.
- **No Render Spin-Down Missed Crons:** External GitHub Actions Cron hits `POST /api/cron/nightly-crawl` and `POST /api/cron/morning-digest` verified via `X-Cron-Secret`.
- **Encrypted BYOK Gemini Keys:** User keys are encrypted at rest with AES-256-GCM (`api/src/lib/crypto.ts`).
- **Resilient LLM JSON Parsing:** Fence-stripping sanitizer + Zod validation (`api/src/lib/llmJson.ts`).

## Local Setup

```bash
# For a fresh checkout, copy .env.example to .env and set the Neon URLs below.
npm install
npm run db:generate
npm run db:deploy
npm run dev:api
npm run dev:web
```

## Personal workspaces

Open **Connect** on your Neon project and select the target branch, database and role. In the root `.env`, set `DATABASE_URL` to the pooled connection string. Turn connection pooling off in the dialog and copy the direct string into `DATABASE_URL_UNPOOLED`. Keep the TLS parameters in both URLs. Set these variables in the API hosting environment for deployment. Run `npm run db:deploy` from the repository root to apply the checked-in migrations. Start the API and web development servers in separate terminals. The Vite proxy sends same-origin API requests to port 4000.

Choose **Sign In / Create Account**, create an account, then save a Gemini API key in **Integrations**. **Profile & Resume** accepts a PDF, DOCX, UTF-8 TXT or pasted text. **Add Reel or Job URL** accepts a public URL, caption, job description or MP4 clip. Files are limited to 4 MiB. A successful capture creates a personal lead and queue entry together. If a post requires login, paste its caption or attach the clip.

Authentication uses revocable seven-day HTTP-only session cookies. Production requires HTTPS, an explicit frontend origin in `CORS_ORIGIN`, a random 32-byte hex `ENCRYPTION_KEY` and a private `CRON_SECRET`. Keep the encryption key stable across deployments. Prefer serving the frontend and API on the same site. Cross-site deployments require `SESSION_CROSS_SITE=true` and browser support for cross-site cookies. Configure `VITE_API_URL` at frontend build time if the API has a separate origin. Set `GEMINI_MODEL` to a model available to your users with structured-output, URL-context and media support.

## Discovery, morning queue and integrations

For an empty Neon database, run `npm run db:deploy` during release. Both the initial schema and the discovery/integrations migration are included. If a database was initialized with the Phase 3 `db push`, first verify it matches the initial migration and baseline that migration with `prisma migrate resolve --applied 20261204000100_phase3 --schema api/prisma/schema.prisma`. Then apply pending migrations.

Set the GitHub Actions repository secrets `API_BASE_URL` (HTTPS API origin) and `CRON_SECRET` (same secret as the API). Enable the scheduler on the default branch. Use **Actions → Refill Scheduler → Run workflow** to seed the first queue. Direct ATS boards are selected by the three slug lists in `.env.example`. Choose actual board identifiers for the employers you want to follow. The backend feature flags enable or disable each adapter. The latest Himalayas India search page supplements complete ATS and Remotive feeds. Provider links and attribution appear on each listing. Public roles are available at `/#discover`.

The 23:00 IST crawl refreshes listings, checks closures, scores jobs against profiles, and prepares up to six curated matches per person plus their captured leads. Gemini uses each user’s saved key for outreach drafts. Editable Gmail compose links and copy buttons keep sending under user control. An unavailable Gemini key or failed generation leaves a basic draft. Applied, skipped and snoozed decisions survive crawls. The 09:00 IST digest and quarter-hour checks deliver to linked chats once per IST day when due; GitHub scheduling delays can affect delivery time.

### Home and smart applications

Open `/#account/home` to review the latest matches. Today uses midnight IST. Pending counts picked jobs, and a submitted application with no outcome becomes due for follow-up after five days by default. Change its stage manually in Home or Applied. Possible duplicates remain visible for review.

- **Hidden jobs** uses public Telegram crawler observations and indexed LinkedIn hiring posts. Set `SERPAPI_API_KEY` on the crawl worker for LinkedIn discovery. The feed shows unverified posts first seen within 30 days.
- **Smart applications** ranks the first six pages of each saved PDF against role and skill keywords on the API server. If text extraction fails, it uses the filename. Review the suggested PDF, supported Lever or Greenhouse answers and draft before submitting. Set `VITE_GOOGLE_CLIENT_ID` in the web build environment and enable Gmail API for direct send.
- **Match alerts** require `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT` on the API. In Settings, enable device notifications and then instant alerts. An eligible match scoring at least 80 triggers a grouped Web Push after capture or a scheduled crawl. The quarter-hour check retries missed runs. Devices start with alerts off, and only active sessions receive them.
- **Referral ranking** uses public headline evidence. Enter a college in the referral panel to include it in the search and ranking. Verify affiliations and willingness to refer before contacting someone.

### Career Copilot

Sign in, fill in your profile and open **Details → Career Copilot → Review fit** on a saved lead or indexed discovery job. Save a live web search result first. The review uses the same eligibility and scoring rules as the queue. Open roles scoring at least 70 without a stretch requirement get an Apply recommendation. Missing information triggers review. Nothing is submitted.

The basic review, practice questions and editable-by-copy drafts work without a model. For personalized drafts choose Gemini or, when configured on the API, Groq. Gemini also supports company research with source links. Drafts use job and profile evidence. Research receives just the employer and role. Successful model responses are cached in process for up to 15 minutes by account and job/profile revision. No new database tables or background model calls are required.

**Use with CareerOps** copies the listing for a local [career-ops](https://github.com/career-ops-hq/career-ops) session. Refill implements its own review workflow and does not run a CLI on the server.

### Insights and marketplace

Run `npm run db:generate` for development. Apply the additive `20261225000100_career_marketplace` migration with `npm run db:deploy` as part of the database release before starting the updated API.

- Open `/#account/insights` for application history, source breakdowns and referral replies. Set a 3, 5 or 7 day follow-up interval, your college for referral searches, and an exact-name company watchlist. The college can be included in Gemini referral searches. Watchlist notifications use the device match-alert setting. Daily follow-up reminders are opt-in, use registered devices, and run on the scheduled check after 09:00 IST.
- Record actual outcomes in Applied or Referrals. The analytics count each application once per metric, using recorded changes since submission. Older applications have only their current outcome until you update them. Copying a message or opening Gmail does not record a send.
- In `/#account/marketplace`, candidates can publish a separate search card, exclude employers by exact name, and accept or decline invitations. Acceptance shares an email address with that recruiter. Withdrawal removes future access in Refill. Previously viewed information cannot be recalled.
- To enable approvals, set `RECRUITER_REVIEWER_IDS` on the API to trusted internal User IDs separated by commas. The default is empty. A reviewer must verify recruiter identity and company affiliation independently before approving a request under Marketplace > Review access. Account registration alone does not verify employment. A reviewer cannot approve their own account. Revocation removes search access and closes listings.
- Approved recruiters publish roles with HTTPS application links, then search candidate cards by keyword, location and experience for an active opening. The search ranks up to 500 recently updated eligible cards and displays up to 40 results. Invitations stay inside Refill.

### Local Telegram and scheduled jobs

Run `npm run dev:api` and `npm run dev:web`. With a bot token configured and no webhook origin, the API handles local Telegram polling. For local scheduling, install the Python worker with `python -m pip install -e ./worker`, then run `npm run worker` with that Python environment active. It runs the full crawl at 23:00 IST and checks due digests hourly. Use `python -m worker.cli reel-worker --drain` to process queued reels locally. Hosted deployments check digests hourly and the reel queue every 30 minutes. The two checks share a start time on the hour in IST so the database can sleep between runs.

### Technical jobs and experience

JobSpy runs every three hours for rotating India searches. Direct employer boards, Unstop and supplemental feeds run every six hours. The nightly crawl covers the full query set. JobSpy requests descriptions and reads structured experience ranges. If a source rate-limits a batch, the worker can still use other boards.

The API and worker share `worker/config/catalogue.json`. Technical roles qualify when the required minimum is at most three years, including 3+ and 2-6 year ranges. Titles implying seniority without a stated minimum are excluded. Other technical listings with undisclosed minimums remain visible. Classification uses title patterns and stated requirements, so ambiguous listings may be missed.

Run `python -m worker.prune_catalogue` with `DATABASE_URL` set for a preview. Add `--apply` for removal. Manual and monthly prune runs include this sweep. Personal leads are preserved and linked public records are hidden instead of deleting history.

### Job retention

GitHub Actions runs **Prune stale public jobs** daily at 22:40 IST and on the first of each month at 05:40 IST after the compute reset. It uses the `DATABASE_URL` repository secret. For a manual run, choose **Actions → Prune stale public jobs → Run workflow**. The log reports deleted listings, expired listings and deleted crawl observations in that order.

`worker/prune.sql` removes public jobs last seen and scraped more than 30 days ago unless they have a future deadline or a queue, referral, ingestion or hiring record. Stale linked listings expire in discovery, except for hiring openings. Personal listings and queue entries are preserved. Crawl observations have their own 30-day window since last seen.

### Telegram webhook

Create a bot with BotFather. Configure `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME` (without @), and a random `TELEGRAM_WEBHOOK_SECRET` consisting of letters, digits, hyphens or underscores. Register the deployed HTTPS webhook using Telegram's `setWebhook` method, with `url` set to `https://YOUR_API_HOST/api/telegram/webhook`, `secret_token` set to the same webhook secret, and `allowed_updates` set to `["message"]`. Use Telegram's `getWebhookInfo` to verify registration. Keep the bot token in backend secrets.

Generate a linking code in Integrations and send it in a private chat with the bot within ten minutes. Forward hiring text, links or MP4 videos up to 4 MiB. Guest demo data stays in the browser. See [extension setup](extension/README.md) for user-triggered autofill.
