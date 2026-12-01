# Personal Page Push for Hammurabi Coding Company LLC

This local Chrome extension prepares Facebook Business Page content for R.K.Girdhari to review. It uses an Ollama model running on your computer and requires your approval before the personal workflow writes the reviewed draft to Facebook or attempts its final action.

## Setup

1. In a terminal in this project, run `npm install` and `npm run verify` (or `npm run build` if dependencies are already installed).
2. In Chrome, open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked**, and select the project's `dist` folder. If the extension is already loaded, reload it after rebuilding.
3. Start Ollama. In the extension's **Draft bio & launch post** card, choose an installed model. **Check / Load Model** can download the chosen model if it is not present; model downloads can be several gigabytes. The personal assistant uses the chosen model when available; otherwise it prefers an installed Qwen 3.5 4B model and then another installed model. If Ollama refuses the extension or is unreachable, follow [Ollama setup](docs/OLLAMA.md).
4. Sign in to Facebook yourself and open the Business Page creation, settings, or post screen you manage. The assistant does not sign in for you and must be able to identify the intended Business Page.

## Prepared company profiles

The **Your prepared social content** card contains copy for your Facebook Business Page, LinkedIn Company Page, and YouTube Channel, based on your public company websites. The same drafts and their sources are in [HAMMURABI_SOCIAL_CONTENT.md](HAMMURABI_SOCIAL_CONTENT.md). Review them for accuracy and choose the missing details, including company size, company type, imagery, and available identifiers. Suggested categories and handles are not verified or reserved.

Click **Load Facebook content into my pack** to add the prepared Facebook text and public contact details to empty fields. It switches the pack to Full Launch + Post, preserves existing values, and saves the prior pack in Version History before making changes. It refuses to mix the company data into a differently named pack or an unnamed pack that already contains business information. The button does not enter anything on Facebook; use **Review existing content on this screen**, review the actions, and approve each screen. Selecting **Generate with AI** instead may replace the pack's bio and launch post with a new draft.

LinkedIn and YouTube blocks retain individual **Copy** buttons. The experimental **LinkedIn & YouTube screen assistant** can also review candidate labelled text fields on supported Company Page and YouTube Studio profile routes. Open one intended editor, select its screen in Page Push, and click **Review this screen**. Confirm the target account and compare every current and proposed value. **Approve & apply this screen** fills the recognized fields and, only if an unambiguous final action inside the same form or dialog is explicitly listed, attempts that action once. If no final action is listed, use the platform's final control yourself. LinkedIn Page creation, authority attestations, account setup, categories, file uploads and other unsupported controls remain manual. A suggested handle or identifier may not be available. See [the social form map](docs/SOCIAL_FORM_MAP.md).

This assistant has fixture tests but has not been validated against signed-in LinkedIn or YouTube screens; it may refuse or fail to recognize real controls. A platform may process a value as soon as it is entered. A click attempt is not proof of a saved profile or post; check the platform before retrying. Copying text places it on your system clipboard.

## Generate, review, approve

1. Open Page Push and find **Your personal AI assistant**. If the current pack has no Page name, the assistant starts with **Hammurabi Coding Company LLC**. If it already has a name, that existing name is retained; make sure it matches the Page you intend to edit.
2. Optionally add business facts or select a local `.txt`, `.md`, `.docx`, or readable `.pdf` document. This can improve the draft, but no content-writing is required. Do not include passwords, access tokens, or other credentials. Scanned or unusually encoded PDFs may not be readable.
3. Select **Generate with AI & prepare review**. The AI prepares a bio and launch post and may suggest a category. Missing contact details and hours are left blank unless they can be extracted from the provided facts; existing contact information is preserved. The assistant tries to reject unsupported details, but these checks do **not** prove the AI output or extracted facts are correct.
4. Review the proposed content, the target Page and screen, the exact fields to be applied, and every listed final action. A category is only a suggestion and must match an option Facebook actually offers. If you edit source facts or the pack, generate or plan a new review.
5. Click **Approve & apply this screen** once. Only then does this personal workflow enter the displayed values into Facebook, verify them, and attempt the displayed Save, Create, or Post action. Facebook may process values as soon as they are entered. A recorded attempt is not proof of success: verify the result on Facebook before retrying.

Approval covers **the currently displayed and planned Facebook screen**, not an unattended multi-screen campaign. Facebook may require separate screens and a fresh review and approval for each one. On a later screen, select **Review existing content on this screen** to reuse the generated pack without calling AI again. If multiple open editors have ambiguous Save controls, the personal workflow blocks approval; open one editor at a time. Upload photos, solve captchas, and complete any unsupported controls yourself. The original manual Plan → Draft → Approve & Commit controls remain available; their Draft step can enter values into Facebook before final approval and the manual workflow only warns about ambiguous Save controls.

## Privacy and limitations

- The extension has no cloud AI backend. The optional notes and selected pack facts are sent to the Ollama server on `localhost:11434`. Ollama model downloads, if requested, are handled by Ollama.
- The optional notes/document text is held in the open side panel and is not saved as a separate notes file by Page Push. Extracted fields, generated copy, plans, snapshots, progress, and receipts can be stored in local extension storage. Clear All does not delete your original document, downloads, or data already handled by Facebook.
- The prepared company profiles, public website, and public contact email are bundled into this personal build and remain visible after Clear All. Clearing extension storage also does not clear your system clipboard or the project's source and build files.
- Clearing or editing the pack fences late AI results, but a request already sent to the local model may still finish there. No subsequent AI request is sent for the invalidated draft.
- Before Clear All, stop work in and close other Page Push panels. A known multi-panel race means another open panel may restore stale local data after erasure; a dispatched Facebook action can also finish. See [privacy policy](PRIVACY_POLICY.md).
- This is a development build. Live Facebook behavior, real Ollama generation, and full hands-on accessibility checks are not yet verified for this workflow. Facebook's interface can change; do not rely on the extension to bypass its checks or to publish without review.
