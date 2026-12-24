# Refill pipeline

## Current matching baseline

On refresh, Refill checks the open catalogue and saved queue against the current profile. A one-year candidate can see a two-year opening when stretch is enabled. A three-year minimum is excluded. Unclear requirements go to **Needs review**. Personal captures remain accessible under **Social leads**. **Open Roles** is still a searchable catalogue.

Eligible jobs earn up to 40 points for skills, 30 for role fit, 20 for experience and 10 for freshness. Missing posting dates earn no freshness points. The recommendation threshold is 50. The existing regional mix and six curated jobs in the morning queue still apply. Gemini can add evidence and gaps for up to 12 shortlisted jobs. It cannot assign a score or change eligibility.

## Before rollout

- [ ] Run a staging refresh with PostgreSQL and pgvector. Compare ordering with vectors off and on, confirm only eligible ties change, and measure refresh latency and database reads at production catalogue size.
- [ ] Check a live Gemini batch against a labelled shortlist and confirm the same rankings survive a timeout. Verify a scheduled Telegram digest in a designated test chat after changing stretch preferences.
- [ ] Test the connected Gmail API flow with a configured Google client ID, a designated inbox and a sample PDF. The earlier Gmail Compose test covered a separate delivery path. Check attachment, receipt, duplicate prevention and revoked consent.
- [ ] Test autofill on approved external application forms, including missing fields and file uploads. Stop before submission unless the test explicitly authorizes it.

## Analytics and Search Console

- [x] Added Vercel Web Analytics and Speed Insights for React. Verified page views across hash routes and removal of query strings and fragments in Chromium.
- [x] Set the canonical URL and sitemap to `https://refill.quizzcraft.app/`. Verified that the build can also render the URL-prefix HTML tag using `VITE_GOOGLE_SITE_VERIFICATION`.
- [ ] Enable Web Analytics in the Vercel project, deploy the web build and verify both dashboards with a real visit. The live Analytics script returned HTTP 404 during the pre-deployment check.
- [ ] Verify the Search Console property. Preserve the existing routing CNAME at `refill`. Use Google's separate verification CNAME under `refill.quizzcraft.app`, or the HTML tag for the URL-prefix property. Submit `https://refill.quizzcraft.app/sitemap.xml` after verification and deployment.

## Desktop Chrome extension

- [x] Restored [external application autofill](extension/README.md), one-time pairing, revocation and reviewed question drafts. The desktop Extension page offers a ZIP built from the current runtime files.
- [x] Verified the download, contact filling, draft insertion and revocation with a local test form, PostgreSQL and Chrome for Testing. The test granted localhost access in a temporary extension copy. No applications were submitted.
- [ ] Release the API and web build together. Check the native Chrome permission prompt, then verify representative employer forms using a test profile before submitting anything.

## Mobile app and rollout

- [x] Added the install manifest, standard and maskable PNG icons, standalone queue launch and a public offline page. Chromium reported no installability errors.
- [x] Added direct sharing of links and text with editable preview, discard, sign-in recovery and a check for account changes. Verified duplicate job and Reel shares locally. Telegram capture remains available.
- [x] Added optional session-bound push subscriptions, encrypted storage, per-device delivery claims and cleanup. Verified eligibility, concurrent claims and sign-out with isolated PostgreSQL. Notification delivery and taps were simulated.
- [ ] Follow the [mobile rollout guide](docs/MOBILE.md) to deploy over HTTPS, apply the migration and configure VAPID credentials. Verify the 15-minute scheduler and one live alert on a test account.
- [ ] Test installation, updates, Android sharing from Chrome and Instagram, closed-app delivery, tap-through, account switching, offline recovery and uninstall on a physical phone.

## Matching improvements to evaluate

The reference project's [evaluation rubric](https://github.com/ai-job-search-dev/ai-job-search/blob/babd3443e7f6b109d621108dfda1016cc595c089/.claude/skills/job-application-assistant/04-job-evaluation.md) distinguishes confirmed exclusions from questions a candidate should investigate. Its [ranking workflow](https://github.com/ai-job-search-dev/ai-job-search/blob/babd3443e7f6b109d621108dfda1016cc595c089/.claude/commands/rank.md) also tracks deadlines and prior decisions. Refill now separates unclear jobs. The following work remains open.

- [ ] Let users resolve a missing requirement using a source excerpt, then recheck the listing. Add review pagination and track corrections when an employer edits a post.
- [ ] Add optional country-specific work authorization, sponsorship, language proficiency and salary preferences. Use candidate-supplied facts and explicit employer requirements. Send ambiguous cases to review.
- [ ] Capture personal deal-breakers and career goals. Show which preferences affected a decision and link employer research to dated sources.
- [ ] Highlight closing dates and previous applications across duplicate postings. Distinguish missed deadlines, dismissed jobs and temporary extraction failures.
- [ ] Audit old posting dates that may reflect import time. Check the accuracy of ranges, preferred qualifications and alternative experience paths against real listings.
- [ ] Build a labelled evaluation set across roles, locations and experience levels. Compare false exclusions, ineligible recommendations, review volume and precision among the top 12 before tuning weights. Track outcomes separately from eligibility.
