# Refill mobile rollout

## Deploy

1. Serve the production web build at the root of an HTTPS origin. Keep `/sw.js`, `/site.webmanifest`, the PNG icons and `/offline.html` publicly accessible. Serve the worker as JavaScript with revalidation enabled. Avoid redirects and HTML rewrites for these assets.
2. Configure the API origin, cookie settings and CORS for the deployed app. Prefer a same-origin `/api` proxy. Confirm sign-in works from the installed app.
3. Review pending migrations against the intended database. Run `npm run db:deploy` before starting the updated API and `npm run db:generate` before building. The new migration adds a session-linked PushDevice table. Keep the API encryption key stable.
4. Run `npx web-push generate-vapid-keys` once in a private terminal for each deployment environment. Save the key pair as `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` in the API secret store. Set `VAPID_SUBJECT` to the public HTTPS site URL or a monitored mailto address. Keep the private key out of Git, browser builds, logs and screenshots. Rotating keys requires subscribing devices again.
5. Build with `npm run build`. Publish the web assets and start the API. Verify the scheduler has `API_BASE_URL` and `CRON_SECRET` in GitHub Actions. It requests `/api/cron/morning-digest` every 15 minutes. Actual delivery depends on the scheduler and device connectivity.

## Use

- On Android, open the site in Chrome. Choose **Install Refill** in Settings when available, or use Chrome’s **Add to Home screen → Install**. The installed app opens the morning queue.
- Share a link or text from another app and choose **Refill**. Review the account, link and caption. Choose **Extract and save lead** or **Discard share**. The draft survives sign-in and offline retry in the same tab. Unopened drafts expire after 30 minutes. Clips can be attached in the form. Telegram remains available.
- In Settings, turn on **Enable notifications** for the current device and allow browser permission. Ensure **Enable digest** is checked and save the desired IST time. Telegram and push use the same time, with separate delivery records.
- A notification requires an eligible queued match. It opens the queue and contains no employer, role or applicant information. Alerts stop at sign-out or session expiry. Enable them again after signing back in.

## Verification

- With a same-origin web build and Playwright Chromium installed, run `node --test web/mobile.test.mjs`. This checks the manifest, service worker, offline share recovery, review, discard, cache contents and simulated notification navigation.
- After the API build, run `node --test api/test/push.test.mjs` with test environment settings. The suite checks VAPID signing, endpoint validation, current eligibility, duplicate claims, transient failures and expired endpoints.
- On an HTTPS staging site, install from a physical Android phone. Share a job link, caption and Instagram Reel from their native share sheets. Check save, discard, sign-in, repeated shares, offline retry and background extraction.
- Use a designated test account to check blocked permission, opt-in, one scheduled alert with the app closed, tap-through, disabling notifications and sign-out. Check a second account on the same phone. Verify an app update after closing all open app windows, then uninstall.

See the [Chrome Web Share Target guide](https://developer.chrome.com/docs/capabilities/web-apis/web-share-target), [push subscription guide](https://web.dev/articles/push-notifications-subscribing-a-user) and [web-push library](https://github.com/web-push-libs/web-push).
