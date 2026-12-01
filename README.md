# Page Push

The browser extension in `dist/` assists with Facebook Business Page setup. In the manual workflow
it drafts into the open page before final approval; the personal AI workflow previews its plan before
applying it after approval. A person explicitly approves each planned screen's final actions.
Facebook may process values when entered and outcomes must be checked there.
Its setup-sprint tiers are Essentials ($5), Standard Business ($15), and Full Launch + Post ($50).
Facebook behavior has fixture coverage, but the end-to-end live Chrome release check is still open.

## Personal AI assistant

The side panel also has a personal workflow for Hammurabi Coding Company LLC and R.K.Girdhari.
An installed local Ollama model prepares a bio, launch post and available Page details. It shows the
content and the actions for the current Facebook screen before writing anything through this workflow;
one **Approve & apply this screen** click then applies the reviewed draft, verifies it and attempts the
listed final action. Other Facebook screens require their own review and approval. AI output and
extracted facts must be checked by the person; Facebook success remains unverified. Optional local
business documents can improve the draft. Setup, privacy and limitations are in
[PERSONAL_PAGE_PUSH.md](PERSONAL_PAGE_PUSH.md).

The personal build also includes [prepared company content](HAMMURABI_SOCIAL_CONTENT.md) for a
Facebook Business Page, LinkedIn Company Page and YouTube Channel. The Facebook draft can be loaded
into empty pack fields with a version backup. An experimental LinkedIn/YouTube screen assistant
previews recognized fields and an applicable final action before approval; it has synthetic tests,
but no live account validation. Unsupported fields remain manual. The [social form map](docs/SOCIAL_FORM_MAP.md)
lists platform screens, content mappings and missing choices. Built-in content is not removed by Clear All Local Data.

The repository also contains Devpost and AppSumo submission-layer libraries and tests. They are
not wired into the shipped browser extension. Their example offers are a **Hackathon Submission
Sprint** ($25) and an **AppSumo Application Service** ($200).

The library submission flow has four steps:

1. The person signs in and opens the submission form.
2. `planDevpost` or `planAppSumo` reads that page and builds a plan from the pack.
3. `executeDraft` writes the draft. Invites, the terms checkbox, and submit are not in this step.
4. The phone shows `plan.preview`. `approve(plan)` is the tap. `executeCommit` checks that hash, re-reads the draft, then runs the commit actions.

The shim writes a draft in one pass. Anything that sends email, accepts terms, or submits waits for that tap. Devpost's reCAPTCHA stays on the page until the person solves it. A confirm token does not clear it, and a token for one hackathon does not submit another.

Files the browser will not accept from a script (thumbnails, the AppSumo hero, screenshots, redemption-code CSVs) stay on the file input. Attach them before commit. The shim does not read or store codes, licensing private keys, or account passwords. Trust-signal URLs (Stripe ARR, company LinkedIn, G2, Capterra) stay manual. Headquarters, categories, and "alternative to" values have to be chosen from the options already on the page.

## Layout

| Path | What it is |
| --- | --- |
| `schemas/schema_devpost.json` | Hackathon field map, limits, and the $25 offer |
| `schemas/schema_appsumo.json` | Listing field map, `writesTo` paths from the AppSumo brief, and the $200 offer |
| `examples/` | A Northline pack for each platform |
| `src/shims/devpost.ts` | Plan a page, or a sprint across several open hackathon pages |
| `src/shims/appsumo.ts` | Plan the partner editor, plus `renderListingPaste` when the editor is not open |
| `schemas/schema_facebook.json` | Business Page field map, the $5 / $15 / $50 tiers, and Page-admin signals (hours remain unverified live) |
| `src/shims/facebook.ts` | Plan a Business Page creation or settings view; guard checks for the intended Page name and admin signals outside creation |
| `docs/research/facebook-dom.md` | How Facebook's Lexical composer and React inputs accept text |
| `src/plan.ts` | Label binding, limits, and the plan hash |
| `src/execute.ts` | Draft, phone confirm, commit |

AppSumo also documents an official MCP at `https://appsumo.com/mcp/` (`update_submission`). `writesTo` on each field is the path that tool expects. This package fills the editor that is already open. It does not call the MCP.

## Build the extension

```bash
npm install
npm run build        # writes the unpacked MV3 extension to dist/
npm run verify       # typecheck, compliance lint, tests, then build
```

The GitHub Actions workflow verifies the project and provides separate downloadable extension and
social-content artifacts. It does not update social accounts: see [social release and approval](docs/SOCIAL_RELEASE.md)
for the per-screen approval process, remaining manual steps, and deployment limitations.

In Chrome, open `chrome://extensions`, turn on Developer mode, click **Load unpacked**, and choose `dist/`. The root `manifest.json` is the source; its paths are relative to `dist/`, so load `dist/`, not the repository root.

The bundles start at `src/extension/` and import the engine through `src/browser.ts`. `src/index.ts` (which also exports the Node-only Candle runner) is for Node and tests. The build fails if a bundle reaches a `node:` module, `src/draft/candle.ts`, `native/`, or `daemon/`.

## Binding

Controls are found by their visible label, the same strings Devpost's help center and the AppSumo listing brief publish. Devpost does not publish input `name` attributes, so the shim does not depend on them. An unknown required question on a hackathon page blocks that page until the pack has an answer. An optional unknown question is left alone and named in `plan.warnings`.

Repeated rows (pricing tiers, feature stories, FAQ pairs) are the nearest `fieldset`, `tr`, `li`, or element marked `data-tier`, `data-feature`, `data-story`, or `data-faq` around the labelled input. The shim clicks the section's add button (`Add tier`, `Add feature`, `Add story`, `Add FAQ`) until the row count matches the pack. It does not invent a row the page refused to add.

Tag widgets get each value and an Enter key. Taxonomy widgets get a click on the matching option. If the option is not in the list, the field is left empty.

## Limits that bite

Devpost, from the help center (checked October 2026):

- Project name, 60 characters.
- Hackathon tagline, 140 characters, tightened when the live input's `maxlength` is lower. The portfolio elevator pitch is a different cap and is not this sprint.
- Built with, 1 to 25 tags.
- Demo video, a public `https` URL on YouTube, Vimeo, or Youku. The participant-facing error is "Must be a valid YouTube, Vimeo, or Youku url."
- Project story is one markdown field. `project.storySections` is composed under the headings Devpost already prompts: Inspiration, What it does, How we built it, and the rest.
- Teammate invites send email, so they are commit actions.

AppSumo, from the listing brief:

- Product name 3–50, tagline 3–100, unique selling proposition 15–40, intro up to 205, exactly two TL;DR bullets of up to 128 characters and at least three words.
- 2–4 feature stories. Pricing is Codes or Licensing, 1–10 tiers, prices from $1 to $9,999. An entry tier over $49 is a warning, not a block.
- Founder narrative is at least two paragraphs. Founded is a full day (`YYYY-MM-DD`), not a year.
- Copy warnings follow the brief's voice rules: no em dash, no exclamation mark, no emoji, and none of the filler words listed in the schema.
- `renderListingPaste` returns the brief's markdown shape plus any submit-time gaps. Images are named as "attach in the Media section." The shim does not pretend it uploaded them.

## Use

```ts
import { approve, executeCommit, executeDraft, planDevpost } from "./src/index.ts";

const plan = planDevpost(document, pack, pageUrl);
const draft = executeDraft(document, plan);
if (draft.unconfirmed.length === 0 && plan.errors.length === 0) {
  // plan.preview is the phone screen. approve() is what the tap handler calls.
  executeCommit(document, plan, approve(plan));
}
```

`planDevpostSprint` does the same across `{ url, document }[]` for forms the person already opened. Each hackathon has its own terms flag and its own confirm. The sprint does not sign in, does not create the project, and does not walk a hackathon index.

Check the label strings against a live logged-in page before using a plan on a real account. The fixtures in `test/` are the label contract from the published docs, not a copy of Devpost's or AppSumo's markup.

## When a write or a draft fails

`executeDraft` keeps going if one field does not stick or throws. That field id is in `unconfirmed`. Pass `{ trace }` to record phase, code, and field id. The trace does not store what was written.

`executeCommit` still refuses the whole commit on the first failure. `CommitRefused.applied` lists commit actions that already ran, so a later failure still tells you which invites went out. Fix the page before tapping confirm again.

If AppSumo fields come back unconfirmed, `recoverListing` returns the same markdown as `renderListingPaste` plus a `paste-fallback` warning. `renderDevpostPaste` is the hackathon copy block for the same situation. Neither one clicks submit.

## Sprint receipts and local data

An approval that reaches the commit step can add an attempted, partial, or refused entry to a local
sprint receipt; a click that fails earlier verification may not be recorded. An attempted action is
not proof that Facebook saved, created, or published anything. Check Facebook directly and do not
retry blindly, especially after an uncertain or partial result. Legacy committed entries are
exported as attempted, not confirmed.

**Download sprint receipt (JSON)** includes the Page name when attributable, a redacted Facebook
URL (its path and `id` and `sk` query parameters are retained, so a Page ID can remain), plan
hashes, timestamps, tier, field IDs and labels, checklist, and any refusal code and message. The
receipt does not separately include drafted field values, but the Page name, URL, labels, and
unredacted refusal text can contain identifying or other sensitive information; review it before
sharing. Its SHA-256 checksum (`verifySprintReceipt` checks it) is not a signature and can be
recomputed.

Replacing a pack (including starting blank, importing, restoring a version, or changing its Page
name) archives existing progress and receipts locally and starts a fresh record for the new pack.
Prior progress can be viewed and archived receipts downloaded. Older records with uncertain
ownership are marked unknown and may be mixed. **Clear current progress and receipts** clears only
the current record after confirmation; it leaves archives and pack versions. There is no individual
archive-delete control: **Clear All Local Data** removes all local archives and other extension
data after confirmation. Exported pack and receipt files must be deleted separately.

Wait for other panels' work to finish, close other Page Push panels/windows before Clear All, and
keep them closed until it finishes: each panel has its own write queue, so another panel can write
stale data back after the erase. A Facebook action already dispatched may still finish; check
Facebook. If clearing fails, retry. The extension
uses `chrome.storage.local`, never `chrome.storage.sync`; `npm run lint` checks that restriction.
Store disclosures are in [docs/CHROME_WEB_STORE.md](docs/CHROME_WEB_STORE.md).

## Client-pack version history

Use **Save current version** to keep a local snapshot of the client pack. Up to 20 recent snapshots
are retained across packs in this browser and contain the pack's values; a snapshot matching the
newest is not added. Restore a listed version to replace the current pack; Page Push first saves
the current pack unless it matches the newest snapshot, archives existing progress and receipts,
clears the previous plan and checklist, and requires a new plan. Restoring does not write anything
to Facebook. **Clear All Local Data** also removes these snapshots.

## Bio and launch-post drafting in the side panel

The side panel card "Draft bio & launch post" has an offline draft that needs nothing installed, and
an optional local Ollama path (`http://localhost:11434`, default model `qwen3`) with one-click
**Check / Load Model** and **Draft Copy with Ollama**. Drafts go into the pack for review and reach
Facebook when you click Draft after planning, before final approval. Facebook may process it then;
Approve & Commit attempts the final action, which you must verify on Facebook. A real Ollama check
is still pending. Setup, the checks a model draft must pass, and
the Windows `OLLAMA_ORIGINS` fix for HTTP 403 are in [docs/OLLAMA.md](docs/OLLAMA.md).

## Local Qwen3 draft

Copy drafts can come from a Candle runner pinned to Hugging Face `Qwen/Qwen3-0.6B-GGUF`, file `Qwen3-0.6B-Q8_0.gguf` (Q8_0, 639,446,688 bytes, the only GGUF in that repo). The tokenizer is `Qwen/Qwen3-0.6B` `tokenizer.json`. Checksums and revisions are in `models/qwen3-0.6b-q8.json`. The weights are not in git.

```bash
npm run model:pull
rustup toolchain install stable --profile minimal
npm run model:build
```

`npm run model:build` compiles `native/candle-drafter` with Rust 1.88 or newer (the crate's `rust-toolchain.toml` selects stable). The binary reads the GGUF through Candle's quantized Qwen3 loader, samples greedily, and stops when the reply contains one JSON object.

`draftCopy` asks the local process for JSON, then checks length, voice, and that every content word, URL, email, date, and dollar amount already appeared in the facts. A slogan such as "reliable and affordable" is rejected when those words are not in the facts. A timeout, a missing file, invalid JSON, or a rejected field falls back to sentences from those facts. Facts that look like a private key, an API key, or redemption codes are not sent. The drafter does not fill the page and does not call `executeCommit`. Headquarters, taxonomy slugs, and prices stay in the pack you typed. `PAGE_PUSH_QWEN_SMOKE=1 npm test` runs one real completion when the weights and the release binary are both on disk. Ordinary `npm test` does not.

```ts
import { candleRunner, draftCopy } from "./src/index.ts";

const draft = await draftCopy({
  platform: "appsumo",
  facts: "Northline tracks retainer hours for agencies. Clients see burn before the month ends.",
  fields: [
    { id: "tagline", maxLength: 100, minLength: 3 },
    { id: "usp", maxLength: 40, minLength: 15 },
  ],
}, candleRunner());
```
