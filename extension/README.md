# Refill Application Bot & Autofill

Load the `extension` directory through Chrome’s **Extensions → Developer mode → Load unpacked**, or package its contents with `manifest.json` at the archive root.

1. Parse a resume in Refill. Under **Integrations → Extension autofill**, generate and copy the pairing string.
2. Paste it into the extension popup and select **Connect profile**.
3. Open a supported job application page (Greenhouse, Lever, Ashby, Workday, Naukri, Indeed India, Internshala, Unstop, Wellfound, Google Forms):
   - Use **Fill empty contact fields** in the popup for standard name/email/phone/links.
   - Click the floating **Refill Apply Bot** launcher (or **Open floating question bot** in the popup) to scan screening questions on the form or paste any custom question, generate a resume-grounded draft (Gemini primary + free lightweight fallback model), and insert it for review. The extension never auto-submits forms.

The pairing credential stays in `chrome.storage.local` restricted to trusted extension contexts and is used only by the MV3 background service worker when calling the paired Refill API.
