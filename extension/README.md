# referFill ATS Autofill

Load the `extension` directory through Chrome’s **Extensions → Developer mode → Load unpacked**, or package its contents with `manifest.json` at the archive root for distribution.

1. Parse a resume in referFill. Under **Integrations → Extension autofill**, generate and copy the pairing string.
2. Paste it into the extension popup and select **Connect profile**.
3. On a Greenhouse, Lever or Ashby application, select **Fill empty fields**. Review the filled values and submit the application yourself.

The popup requests only name, email, phone, location and professional links from the paired referFill API. The pairing credential stays in extension-local storage restricted to trusted extension contexts. Each fill checks the credential with the API. The content script receives contact fields only. It skips populated, hidden and unsupported fields. Disconnect locally to remove the credential, or revoke it in the web workspace to invalidate every copy.

Chrome Web Store submission details: single purpose is user-triggered contact-field autofill on supported application sites. `activeTab` identifies the tab the user chose, `storage` remembers the pairing, and content scripts run on the four ATS origins in the manifest. Distribution requires the publisher’s store listing, screenshots, privacy disclosures and support contact.
