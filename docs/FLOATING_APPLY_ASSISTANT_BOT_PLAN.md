# Future Plan: Floating Job Application Assistant Bot (Resume-Grounded Q&A)

## 1. Vision & Product Goal

Extending Refill's existing MV3 Chrome extension (`extension/`) from static contact autofill into a **floating, page-aware application assistant bot** that runs side-by-side on any job application form (`Greenhouse`, `Lever`, `Ashby`, `Workday`, `Naukri`, `Indeed`, `Internshala`, `Unstop`, `Wellfound`, Google Forms, and custom company portals).

Instead of copying questions into ChatGPT or switching tabs while filling long screening forms, the candidate sees a compact **floating widget** on the application page where they can:
1. Click a detected question field (or highlight/paste any custom form question) and **send it directly to the bot**,
2. Receive a **tailored, truthful answer grounded in their Refill resume (`CandidateProfile`) and the active job listing**, respecting word/character limits and tone, and
3. Click **Insert into field** or **Copy** after reviewing — with strict human-in-the-loop safety (**never auto-submits**).

---

## 2. Current Foundation in Referfill

This design builds directly on existing infrastructure:
- **Chrome Extension (MV3):** `extension/manifest.json`, `extension/content.js`, and `extension/popup.js` already pair with Refill via a 64-hex scoped `extensionTokenHash` (`chrome.storage.local`) and dispatch React/framework-safe `input`/`change` events using prototype value setters.
- **Extension Auth & Profile Endpoint:** `api/src/routes/integrations.ts` (`extensionProfile`) validates `Authorization: Bearer <64-hex token>` against `User.extensionTokenHash` and serves `CandidateProfile` data under strict `chrome-extension://*` CORS (`api/src/index.ts`).
- **Structured Resume Data & LLM Extractor:** `CandidateProfile` stores `fullName`, `email`, `phone`, `location`, `linkedinUrl`, `githubUrl`, `portfolioUrl`, `experienceLevel`, `yearsOfExperience`, `targetRoles`, `skills`, `rawResumeText`, and `parsedJson`; `api/src/lib/gemini.ts` provides `zod`-validated structured JSON generation (`extract`).

---

## 3. Target User Experience

```mermaid
flowchart LR
  U[Candidate opens Job Form] --> F[Floating Refill Pill - Bottom Right]
  F --> M1[Mode 1: Auto-Scan Form Fields]
  F --> M2[Mode 2: Ask / Target Any Question]
  M1 --> Q[User clicks Draft on a question field]
  M2 --> Q
  Q --> API[POST /api/extension/answer-question]
  API --> FPATH{Standard Fact or Open Question?}
  FPATH -->|Standard Fact| DET[Deterministic Profile Lookup - 0 AI tokens]
  FPATH -->|Open Screening Question| AI[Gemini JSON Answer grounded in Resume + Job Context]
  DET --> PREVIEW[Floating Bot Draft Card with Evidence & Missing-Fact Flags]
  AI --> PREVIEW
  PREVIEW -->|User approves| INJECT[Framework-Safe Fill into Targeted Input / Textarea]
```

### Interaction Modes
1. **Inline Field Sparkle + Quick Send:**
   - Every eligible multi-line `<textarea>`, screening `<input type="text">`, or custom `contenteditable` prompt field gets a lightweight sparkle anchor (`Ask Refill`).
   - Clicking **Ask Refill** extracts the field's question prompt, placeholder, `maxLength`, sibling constraints (e.g., `"Max 500 characters"`), and populates the floating bot drawer automatically.
2. **Floating Widget Chat / Drop Box:**
   - A draggable, collapsible **Shadow DOM** floating panel (`#refill-assistant-root`) pinned bottom-right.
   - Displays all scanned unanswered screening questions on the current page, plus a manual box where the user can paste/edit *any* question field text (or right-click -> *Send question to Refill Bot*).
   - Controls per draft: **Tone** (`Concise`, `Detailed / STAR`, `Technical`), **Length cap** (`1-2 sentences`, `~100 words`, auto-detect `maxLength`), **Regenerate**, **Copy**, and **Insert into field**.
3. **Human-in-the-Loop Guarantee:**
   - The extension never clicks `Submit`, `Apply`, or final confirmation buttons.
   - Any missing detail required by a prompt (e.g., exact expected CTC, notice period, visa sponsorship status, graduation month) is explicitly flagged so the user fills it intentionally instead of hallucinating.

---

## 4. Architecture Overview

### A. Chrome Extension (`extension/` Upgrades)
1. **Isolated UI via Shadow DOM (`floating-bot.js` + `floating-bot.css`):**
   - Attach `{ mode: 'open' }` ShadowRoot on `document.documentElement` so host ATS stylesheets (`Tailwind`, `Bootstrap`, Workday CSS resets) never distort the bot UI and bot styles never leak onto the application page.
   - Manifest V3 CSP compliant: zero inline `<script>`, zero `eval()`, pure DOM APIs.
2. **Background Service Worker Bridge (`background.js`):**
   - Content scripts on `https://boards.greenhouse.io/*`, `https://myworkdayjobs.com/*`, `https://www.naukri.com/*`, `https://in.indeed.com/*`, etc. send question payloads to `background.js`, which reads the stored pairing origin + bearer token from `chrome.storage.local` and calls `POST <origin>/api/extension/answer-question` with `credentials: 'omit'`.
   - Keeps raw bearer tokens isolated inside extension-trusted storage and out of page window context.
3. **Resilient DOM Question Scanner & Multi-Step SPA Support:**
   - `extractFieldQuestion(el)`: checks in priority order `<label for=...>`, `aria-labelledby`, `aria-label`, parent/fieldset `<legend>` or heading, sibling prompt text (`div`, `p`, `span`), and `placeholder`.
   - `MutationObserver` + URL-change watcher re-scans dynamically revealed steps on multi-page flows (Workday multi-step wizards, Naukri apply drawers, Ashby conditional questions).
   - `setFieldValueSafely(el, text)`: uses prototype value descriptor setters for React/Angular/Vue controlled inputs/textareas, handles `<select>` / radio matching when options are sent cleanly, and briefly highlights the filled field for review.

### B. Backend API (`api/src/routes/integrations.ts` & `api/src/lib/applyAssistant.ts`)
1. **CORS & Auth Expansion (`api/src/index.ts`):**
   - Expand `/api/extension/*` CORS rule to allow `GET` and `POST` from `^chrome-extension://[a-p]{32}$` with `Authorization`, `Content-Type` headers, plus dedicated `rateLimit` (e.g., 30 requests / minute per user/IP).
2. **Endpoint: `POST /api/extension/answer-question`**
   - **Request Schema (`zod` strict):**
     ```ts
     {
       question: string (min 2, max 1000),
       fieldType?: 'text' | 'textarea' | 'select' | 'radio' | 'checkbox' | 'number',
       options?: string[],         // Present for radio / select / dropdown prompts
       maxLength?: number | null,  // Detected input maxLength or character cap
       pageUrl: webUrl,            // Validated HTTP(S) URL of current application form
       jobContext?: {
         jobLeadId?: string,       // Optional match to saved Refill JobLead
         company?: string,
         role?: string,
         descriptionSnippet?: string
       },
       tone?: 'concise' | 'star' | 'technical',
       userHint?: string           // Optional candidate note: e.g. "highlight payment gateway project"
     }
     ```
   - **Response Schema (`zod`):**
     ```ts
     {
       answer: string,             // Ready-to-insert answer within maxLength if provided
       selectedOption?: string,    // Exact match from `options` when fieldType is select/radio
       confidence: 'HIGH' | 'MEDIUM' | 'NEEDS_INPUT',
       usedEvidence: string[],     // Resume bullets/skills/projects cited
       missingFacts: string[],     // Unverified items e.g. ["noticePeriod", "expectedCtc"]
       source: 'deterministic' | 'ai'
     }
     ```
3. **Optional Batch Endpoint: `POST /api/extension/answer-batch`**
   - Processes up to 8 visible page questions in a single Gemini call (mirroring `aiRankJobs` batching in `api/src/lib/aiMatching.ts`) to stay well within free-tier RPM/RPD quotas (`gemini-3.5-flash-lite` + `gemini-3.1-flash-lite` fallback).

---

## 5. Answering Engine & Anti-Hallucination Rules

### Tier 1: Deterministic Fast-Path (0ms, 0 AI Quota)
Pattern-match structured/standard application prompts directly against `CandidateProfile` (+ optional saved Q&A defaults):
- Contact & identity links (`Full name`, `Email`, `Phone`, `City / Location`, `LinkedIn`, `GitHub`, `Portfolio`).
- Numeric experience (`Total years of experience` -> `yearsOfExperience`).
- Explicit saved Q&A profile attributes (Phase 2 schema additions below): notice period, current CTC, expected CTC, work authorization, relocation preference, gender/pronouns only if explicitly saved by user.

### Tier 2: Grounded AI Drafting (`extract` via Gemini JSON Mode)
For behavioral, motivation, technical experience, and role-fit questions (e.g., *"Why do you want to work at Razorpay?"*, *"Tell us about a scalable backend system you built"*, *"Describe your React & TypeScript experience"*):
- **Inputs assembled server-side:**
  - Candidate `skills`, `targetRoles`, `yearsOfExperience`, `experienceLevel`, `parsedJson` (projects, experience bullets, education), bounded `rawResumeText` snippet, and saved screening defaults.
  - Active job context: looked up by matching `pageUrl` against user's saved `JobLead`s (`sourceUrl` / `applyUrl`) OR the submitted `jobContext` snippet (`company`, `role`, `descriptionSnippet`).
- **Hard Prompt Constraints:**
  1. Write strictly in **first person** matching the requested `tone` and staying safely under `maxLength`.
  2. Cite **only** employers, job titles, dates, metrics, technologies, and projects verified in `CandidateProfile` (never fabricate years of experience with an unused skill, fake degree details, or invented metrics).
  3. If a question asks for an unverified fact (e.g., *"Are you comfortable commuting to Koramangala 5 days/week?"* or *"Expected CTC?"*) and it isn't stored in preferences, draft a partial template or mark `confidence: "NEEDS_INPUT"` with `missingFacts` instead of guessing `Yes` or inventing compensation numbers.
  4. For `select`/`radio` questions with `options`, choose ONLY an exact string from `options` (or leave `selectedOption` empty if none applies safely).

---

## 6. Data Model Additions (Future Prisma Migration)

1. **Extend `CandidateProfile` (Optional Screening Preferences):**
   - `noticePeriodDays Int?` (e.g. `0` = Immediate, `15`, `30`, `60`, `90`)
   - `currentCtc String?`
   - `expectedCtc String?`
   - `workAuthorization String?` (e.g., `"Authorized to work in India"`)
   - `willingToRelocate Boolean?`
2. **Optional Reusable Q&A Memory Table (`ScreeningAnswer`):**
   - Stores candidate-edited/approved answers keyed by normalized question topic (`notice_period`, `salary_expectation`, `why_role`, `greatest_strength`) per `userId` so approved edits improve consistency across applications.

---

## 7. Security, Privacy & Performance Guardrails

- **Zero Credential Exposure in Host Pages:** Bearer token stays in `chrome.storage.local` accessed only by `background.js` / `popup.js`; host page JS cannot read the Refill token or full resume JSON.
- **Rate Limiting & Quota Protection:** Protect `/api/extension/answer-question` with `aiLimit`, enforce per-session question caching in extension memory (re-clicking the same untouched question reuses the cached draft cleanly), and fall back across `gemini-3.5-flash-lite` -> `gemini-3.1-flash-lite` on `429`/`503`.
- **Origin & Prompt Hygiene:** Strip hidden DOM elements (`display: none`, `visibility: hidden`, `[aria-hidden="true"]`) during page scanning to mitigate prompt-injection text hidden inside malicious forms; cap question & job snippet lengths server-side with `zod`.
- **User Settings Toggle:** Users can add an explicit domain allowlist/blocklist or pause the floating widget directly from `extension/popup.html`.

---

## 8. Implementation Phases & Verification Plan

| Phase | Scope | Key Deliverables |
| --- | --- | --- |
| **Phase 1: Core Floating Bot MVP** | Extension widget + single-question Q&A API | `POST /api/extension/answer-question`, Shadow DOM floating drawer, field-targeting sparkle button, React/DOM value insertion, deterministic + Gemini grounded drafts, unit tests in `api/test/applyAssistant.test.mjs`. |
| **Phase 2: Screening Defaults & Batch Scan** | Faster multi-question filling & user Q&A preferences | Profile form fields in [Personal.tsx](file:///C:/Me/Referfill/web/src/Personal.tsx) (notice period, CTC, work auth), `/api/extension/answer-batch`, full-page question scanner, approved-answer reuse (`ScreeningAnswer`). |
| **Phase 3: Multi-Portal Adapters** | Broad support beyond Greenhouse/Lever/Ashby | Expanded `manifest.json` matches & field extractors for `Workday`, `Naukri`, `Indeed India`, `Internshala`, `Unstop`, `Wellfound`, `SmartRecruiters`, and Google Forms; SPA multi-step observer & visual highlight states. |

### Verification Checklist (Per Phase)
- Automated API tests mocking `fetch` to verify: auth rejection (`401`), strict `maxLength` adherence, deterministic zero-token hits, anti-hallucination `NEEDS_INPUT` flagging for missing notice period / salary, and exact `options` selection for radio/dropdown prompts.
- Manual MV3 E2E verification across live Greenhouse, Lever, Ashby, Workday, Google Forms, and Naukri application flows checking Shadow DOM isolation, zero auto-submit, and React state change propagation.
