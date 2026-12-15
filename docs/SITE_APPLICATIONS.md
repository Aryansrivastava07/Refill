# Set up website applications

Refill prepares applications from the signed-in queue. Swipe right or select **Auto apply**. Closing the review leaves the role in **Picked by you**. A successful submission moves it to **Applied**. The demo uses sample jobs and local state.

## Gmail with a personal account

1. Create a Google Cloud project and enable **Gmail API**.
2. In Google Auth Platform, configure branding and an external audience. For personal testing, keep the app in Testing and add your Gmail address under **Test users**.
3. In **Data Access**, add `https://www.googleapis.com/auth/gmail.send`. Create a **Web application** OAuth client. Add the exact frontend origin to **Authorized JavaScript origins**, for example `http://localhost:5173` and the HTTPS origin of your deployed frontend.
4. Set `VITE_GOOGLE_CLIENT_ID` on the **web build** and rebuild. For Google sign-in, also set the same ID as `GOOGLE_CLIENT_ID` on the API. First-time Google users choose a Refill backup password, and existing users enter their Refill password once to link accounts. The website uses the public client ID. The access token lasts for the current sending operation. The application does not store Gmail passwords or refresh tokens.
5. In Refill, open **Integrations → Application resumes** and upload a PDF up to 4 MB. Slot 1 is the default. Each application can use a different slot. Uploading a new PDF for profile parsing also updates slot 1.
6. Pick a job with a recruiter email, review the subject, body, recipient and attachment, then authorize Gmail. The message goes from the Google account you choose. **Picked by you** supports reviewing and sending up to ten prepared emails together with a five-second cancellation period.

Google's Standard Tier has no API charge and enforces quotas. Personal Gmail can send to external recipients subject to its sending limits. Public rollout to other users may require sensitive-scope verification, including proof of website ownership. [Gmail sending](https://developers.google.com/workspace/gmail/api/guides/sending) · [Gmail quotas](https://developers.google.com/workspace/gmail/api/guides/quotas) · [OAuth verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification)

## Render and Neon

Use the existing API and web deployments. Set `DATABASE_URL` and `DATABASE_URL_UNPOOLED` on the API, and include the frontend origin in `CORS_ORIGIN`. Put the public frontend origin first if using chat links. Set `VITE_API_URL` on a separately hosted frontend. Keep the existing session and encryption settings.

Run from the repository root.

```sh
npm ci --include=dev
npm run db:generate
npm run build --workspace=api
npm run build --workspace=web
```

Run `npm run db:deploy` once against the target database before starting the new API. If Prisma still reports P1002 for the advisory lock, resolve the competing migration before starting another deploy. Run `npm run start --workspace=api` and publish the web build from `web/dist`.

## Employer forms

| Route | Setup and behavior |
| --- | --- |
| Lever | The API host needs the matching Playwright Chromium headless shell and Linux browser libraries. Run `npx playwright install --with-deps chromium --only-shell` in a build image that permits installing OS packages. Ensure the browser is accessible to the runtime user and Chromium sandboxing is supported. For a project-local installation set `PLAYWRIGHT_BROWSERS_PATH=0` at build and runtime. Refill reads supported public application fields, prefills profile details, shows missing answers for review and submits the selected PDF. Employer verification challenges and unsupported controls open on the employer site. |
| Greenhouse | A participating employer must supply its Job Board application API key. On the API only, set `GREENHOUSE_BOARD_KEYS` to a JSON object mapping its public board token to that key. Review supported questions and send the PDF through the Job Board API. Use the employer page for unconfigured boards and additional compliance controls. [Greenhouse Job Board API](https://developers.greenhouse.io/job-board.html) |
| Other portals | Refill opens the original job page. Submit there, then use **Mark applied** to record it. Naukri and Internshala account creation, sign-in and OTP handling are outside the implemented adapters. |

An ambiguous delivery remains pending. Check Gmail Sent or the employer's confirmation before recording the outcome. Application details show the stored receipt when available. A successful Lever submission attempts to capture a confirmation screenshot.

## Referrals and matching

**Details** opens the existing employee finder and LinkedIn notes. Use a known employee work address to send a reviewed referral request with your chosen PDF. Sent requests appear under **Referrals**. Refill does not independently verify employee mailboxes. Configure a personal Gemini key under **Integrations** or set `GEMINI_API_KEY` on the API for resume parsing, AI extraction and matching. `GITHUB_TOKEN` is optional for GitHub contact lookup.

## Chat and optional WhatsApp

The **Chat** tab shows matched jobs, picks, application history and referral links. After creating a profile, send commands like `Set roles to frontend engineer, product designer`, `Set cities to Pune, Bengaluru` or `Set work mode to remote`. Preferences update the same profile used for matching.

WhatsApp requires a Meta app with WhatsApp Cloud API, a business phone number and a public HTTPS API. Set the following API variables.

| Variable | Value |
| --- | --- |
| `WHATSAPP_PHONE_ID` | Meta phone number ID |
| `WHATSAPP_NUMBER` | Business number with country code, digits only |
| `WHATSAPP_GRAPH_VERSION` | Graph API version enabled for your app, including the leading v |
| `WHATSAPP_APP_SECRET` | Meta app secret for webhook signature verification |
| `WHATSAPP_VERIFY_TOKEN` | A random verification string you also enter in Meta |
| `WHATSAPP_ACCESS_TOKEN` | Token authorized to send messages for that business number |

Set the webhook URL to `https://YOUR-API/api/whatsapp`, subscribe to the messages field and link the number from **Chat → Link WhatsApp**. The site and linked number share the conversation. Submission links return to the website for review and authorization. Check Meta's applicable messaging terms and pricing before enabling this separate channel.

## Coverage compared with Hopin

Refill includes discovery and social leads, the swipe queue, editable Gmail applications, PDF selection, batch review and cancellation, supported board forms, contact discovery, referral messages and history, application outcomes, account export and deletion, workspace chat and optional WhatsApp linking. Refill keeps job-seeker features free.

Hopin also documents automatic board account provisioning, verified and ranked referral recipients, broader board support, mobile push notifications, native Apple sign-in and additional WhatsApp actions. Those capabilities are not fully reproduced here. Refill has no access to Hopin’s private applicant accounts or contact directory. [Hopin help center](https://www.hopinjobs.com/help)

