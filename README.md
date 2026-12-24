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

### Local Telegram and scheduled jobs

Run `npm run dev:api` and `npm run dev:web`. With a bot token configured and no webhook origin, the API handles local Telegram polling. For local scheduling, install the Python worker with `python -m pip install -e ./worker`, then run `npm run worker` with that Python environment active. It runs the full crawl at 23:00 IST and checks due digests every 15 minutes. Use `python -m worker.cli reel-worker --drain` to process queued reels locally. Hosted deployments run the scheduled GitHub Actions workflows.

### Telegram webhook

Create a bot with BotFather. Configure `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME` (without @), and a random `TELEGRAM_WEBHOOK_SECRET` consisting of letters, digits, hyphens or underscores. Register the deployed HTTPS webhook using Telegram's `setWebhook` method, with `url` set to `https://YOUR_API_HOST/api/telegram/webhook`, `secret_token` set to the same webhook secret, and `allowed_updates` set to `["message"]`. Use Telegram's `getWebhookInfo` to verify registration. Keep the bot token in backend secrets.

Generate a linking code in Integrations and send it in a private chat with the bot within ten minutes. Forward hiring text, links or MP4 videos up to 4 MiB. Guest demo data stays in the browser. See [extension setup](extension/README.md) for user-triggered autofill.
