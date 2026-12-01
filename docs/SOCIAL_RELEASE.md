# Social content release and approval

The GitHub Actions workflow in `.github/workflows/verify-and-package.yml` runs on pushes, pull requests, and manual dispatch. It installs locked dependencies and runs `npm run verify` (typecheck, lint, tests, and build). After verification succeeds, the run provides two downloadable artifacts:

- **pagepush-extension-`<revision>`**: the unpacked Chrome extension, with its manifest at the archive root. It includes the social content bundled at the tested revision.
- **pagepush-social-content-`<revision>`**: `content/hammurabi-social.json`, the human-readable review document, and these operating instructions. A pull-request artifact reflects the revision tested by that run, which can be GitHub's synthetic merge revision.

Open the successful run under the repository's **Actions** tab and download its artifacts. Artifacts are subject to the repository's access and retention settings. A local workflow file does not activate GitHub Actions until it is committed and pushed to a repository with Actions enabled.

## Apply reviewed changes

CI does **not** sign in to social accounts, publish, or edit profile fields. The existing Facebook approval is a per-screen action in Page Push; a successful CI run or artifact download is not approval to make account changes.

1. Extract the extension artifact and load the extracted folder in Chrome via `chrome://extensions` → **Developer mode** → **Load unpacked**. Reload the extension when replacing an older build. Confirm the artifact and the content document came from the same run.
2. Review `HAMMURABI_SOCIAL_CONTENT.md` and the target account. Suggested categories, identifiers, and other profile details are not verified. The packaged content is a draft, not evidence that any account exists or was updated.
3. For Facebook, sign in and open the intended Page. Use **Load Facebook content into my pack**; it fills empty fields only and preserves existing values. If an existing field needs an update, edit the pack deliberately and plan again. In the personal workflow, use **Review existing content on this screen**, inspect the exact fields and actions, and click **Approve & apply this screen** only if correct. Each screen needs its own review and approval. In the separate manual workflow, Draft can enter values before final approval and Facebook may process them at that point.
4. For LinkedIn and YouTube, open the correct editor and use the experimental **LinkedIn & YouTube screen assistant**. Review the account, the full current and proposed values, and any listed final action before approving. It may attempt one listed final action only if a unique control is scoped to the same form or dialog; otherwise complete it yourself. LinkedIn Page creation, authority attestations, unsupported fields and images remain manual. The new assistant has not been verified against live signed-in forms. See [the social form map](SOCIAL_FORM_MAP.md); copy-and-paste remains a fallback.
5. Verify the result on each platform. A Page Push attempt or local receipt is not proof Facebook saved or published anything. Check the account before retrying an uncertain or partial action.

Details and limitations are in `PERSONAL_PAGE_PUSH.md`. Do not put passwords, access tokens, or private account data into the content files or downloadable artifacts.

## Automated social deployment status

No unattended account deployment is configured. Page Push works on one open screen at a time with human review; CI success or a generic deployment gate is not approval to change an account. Confirm each account, review the precise changes and final actions, and use the process above.
