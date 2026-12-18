# Refill for desktop Chrome

Open **Extension** in the Refill website on a laptop. Sign in and save a candidate profile.

1. Download the ZIP and extract it into a permanent folder. In a development checkout you can use this `extension` directory directly.
2. Open `chrome://extensions`, enable Developer mode, click **Load unpacked**, then select the folder containing `manifest.json`. Pin Refill.
3. Generate a pairing code on the website, copy it, paste into the extension and choose **Connect profile**. Allow the Refill server origin. Each code is private, expires after five minutes and works once.
4. Open a trusted employer application in its own tab and click Refill. Choose **Fill empty contact fields** or **Open question assistant**. Pick a question, draft an answer and review it before inserting it. Submit manually.

Refill acts on the current top-level HTTPS page when invoked. Embedded forms, custom widgets, file uploads and consent questions may require manual entry. The extension can also be tested on localhost. It does not require permanent access to employer sites.

The connection is independent of website sign-in. One browser can be paired per account. Generating a replacement code revokes the existing connection. Disconnect from the popup or choose **Revoke access** on the website.

## Development and release

The Vite development server and production build provide `/refill-extension.zip` from the five runtime files in this directory. Serve the web build and matching API together. Set `VITE_API_URL` to the HTTPS API origin when it is deployed separately. The extension uses the existing unique `User.extensionTokenHash` field. The browser stores the token in extension-only storage. The server stores its hash.

Run `node --test api/test/extension.test.mjs` after building the API. For an unpacked extension update, replace its files and click Reload in Chrome's extensions page. This build has not been published to the Chrome Web Store.
