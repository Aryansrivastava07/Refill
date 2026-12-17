# Refill pipeline

## Current matching baseline

On refresh, Refill checks the open catalogue and saved queue against the current profile. A one-year candidate can see a two-year opening when stretch is enabled. A three-year minimum is excluded. Unclear requirements go to **Needs review**. Personal captures remain accessible under **Social leads**. **Open Roles** is still a searchable catalogue.

Eligible jobs earn up to 40 points for skills, 30 for role fit, 20 for experience and 10 for freshness. Missing posting dates earn no freshness points. The recommendation threshold is 50. The existing regional mix and six curated jobs in the morning queue still apply. Gemini can add evidence and gaps for up to 12 shortlisted jobs. It cannot assign a score or change eligibility.

## Before rollout

- [ ] Run a staging refresh with PostgreSQL and pgvector. Compare ordering with vectors off and on, confirm only eligible ties change, and measure refresh latency and database reads at production catalogue size.
- [ ] Check a live Gemini batch against a labelled shortlist and confirm the same rankings survive a timeout. Verify a scheduled Telegram digest in a designated test chat after changing stretch preferences.
- [ ] Test the connected Gmail API flow with a configured Google client ID, a designated inbox and a sample PDF. The earlier Gmail Compose test covered a separate delivery path. Check attachment, receipt, duplicate prevention and revoked consent.
- [ ] Test autofill on approved external application forms, including missing fields and file uploads. Stop before submission unless the test explicitly authorizes it.

## Next phase — installable mobile app

1. [ ] **Install from Chrome on Android.** Add a manifest, standard and maskable icons, standalone launch and a service worker. Cache public assets only. Verify fresh install, offline fallback, updates, sign-out and reopening a job link.
2. [ ] **Receive shares directly.** Register a Web Share Target for URLs and text. Preview shared links or captions, preserve the pending share through sign-in and let the user confirm or cancel. Reuse the existing lead capture endpoint, deduplication and background extraction. Test a job link and a Reel link from Android. Keep Telegram capture available.
3. [ ] **Enable optional Web Push.** Add per-device subscriptions, server-side VAPID credentials, opt-in settings and unsubscribe. Respect digest timing in IST, recheck eligibility before sending, prevent duplicate sends and remove expired subscriptions. Verify that tapping a notification opens the right account and queue.
4. [ ] **Verify on a physical phone.** Test permission denial, closed-app delivery, account switching, repeated shares, offline recovery and uninstall. Confirm that no private data remains accessible after sign-out.

## Matching improvements to evaluate

The reference project's [evaluation rubric](https://github.com/ai-job-search-dev/ai-job-search/blob/babd3443e7f6b109d621108dfda1016cc595c089/.claude/skills/job-application-assistant/04-job-evaluation.md) distinguishes confirmed exclusions from questions a candidate should investigate. Its [ranking workflow](https://github.com/ai-job-search-dev/ai-job-search/blob/babd3443e7f6b109d621108dfda1016cc595c089/.claude/commands/rank.md) also tracks deadlines and prior decisions. Refill now separates unclear jobs. The following work remains open.

- [ ] Let users resolve a missing requirement using a source excerpt, then recheck the listing. Add review pagination and track corrections when an employer edits a post.
- [ ] Add optional country-specific work authorization, sponsorship, language proficiency and salary preferences. Use candidate-supplied facts and explicit employer requirements. Send ambiguous cases to review.
- [ ] Capture personal deal-breakers and career goals. Show which preferences affected a decision and link employer research to dated sources.
- [ ] Highlight closing dates and previous applications across duplicate postings. Distinguish missed deadlines, dismissed jobs and temporary extraction failures.
- [ ] Audit old posting dates that may reflect import time. Check the accuracy of ranges, preferred qualifications and alternative experience paths against real listings.
- [ ] Build a labelled evaluation set across roles, locations and experience levels. Compare false exclusions, ineligible recommendations, review volume and precision among the top 12 before tuning weights. Track outcomes separately from eligibility.
