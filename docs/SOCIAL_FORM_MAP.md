# Social screen and field map

The prepared source is [`content/hammurabi-social.json`](../content/hammurabi-social.json); the complete text for review is in [`HAMMURABI_SOCIAL_CONTENT.md`](../HAMMURABI_SOCIAL_CONTENT.md). The mapping below uses official platform guidance researched on December 1, 2026. No signed-in LinkedIn or YouTube screen was inspected, so field labels, routes, controls, validation, and account permissions must be checked on the actual screen. This is a map of documented company-profile and opening-post flows, not a claim to cover every account state or platform feature.

## Facebook Business Page

**Create Page:** The documented flow asks for Page name, category and an optional bio, followed by contact information, location, hours, profile and cover photos, and an action button. WhatsApp can be skipped; invitation and notification choices may follow. The Create Page action occurs before some later setup screens. [1]

- Page name → `facebook.name`: **Hammurabi Coding Company LLC**.
- Category → `facebook.categorySuggestion`: **Software Company**, only if Facebook offers an appropriate option.
- Bio → `facebook.bio`: **Local-first software ideas, thoughtful review, and human-led decisions.**
- Website → `facebook.website`: **https://hammurabi.click/**.
- Public email → `facebook.email`: **hcc@hammurabicodingcompany.com**.
- Phone, street address, postal code, Facebook-specific location and hours → not supplied. Do not invent them or assume the LinkedIn location is a complete address.
- Profile and cover pictures, action-button type and destination → choose approved assets and settings. WhatsApp, invitations and notification preferences require separate choices; do not send invitations or connect accounts by assumption.

**Edit Page and post:** Meta documents Intro, links, contact info, and business details as separate editable sections, with category availability depending on the Page. A Page name-change request may require the account holder's password; Page Push must not collect it. An opening Page post is a separate action. Use `facebook.launchPost` for its full text and verify the Page identity and audience before approval. [2] [3] [4]

Page Push already has Facebook planning, per-screen review and approval, and version history. Its personal path waits for approval before entering the reviewed values and attempting listed final actions. The older manual Draft path can enter values before final approval. Actual Facebook outcomes must be checked on Facebook.

## LinkedIn Company Page

**Create Company Page:** LinkedIn's desktop instructions group the form into Page identity, company details and profile details; its iOS instructions list individual fields, so exact desktop fields and requirements may differ. The creator must confirm the right to act for the organization. [5]

- Name → `linkedin.name`: **Hammurabi Coding Company LLC**.
- LinkedIn public URL → `linkedin.publicSlugSuggestion`: **hammurabi-coding-company**; this is a suggestion, not a verified or reserved URL.
- Website → `linkedin.website`: **https://hammurabi.click/**.
- Industry → `linkedin.industrySuggestion`: **Software Development** if the actual LinkedIn option matches. Choose the option in LinkedIn; a text value alone may not select it.
- Company size and company type → not supplied. Select correct options rather than inferring a size or type from the company name.
- Tagline → `linkedin.tagline`: **Local-first software work, guided by review and human decisions.**
- Authority checkbox → the account holder must truthfully confirm this personally. Page Push does not check it or click Create Page.

**Edit the Page:** Map the LinkedIn About/description to `linkedin.about`, website to `linkedin.website`, and tagline to `linkedin.tagline`. The supplied location is **Eau Claire, Wisconsin, USA**; it is not a street address, ZIP code, or a primary-office designation. LinkedIn recommends additional company details, a logo and other profile sections. Choose approved images and supply any additional required information rather than inventing it. A public business email is not automatically a LinkedIn workplace-verification setting. [6] [7]

**Page post:** LinkedIn documents the admin view → Page posts → Start a post. Map the opening post to `linkedin.openingPost`. Review the publishing identity, exact content, audience and comment settings. The experimental assistant requires the company name visibly inside the composer, not merely elsewhere on the page; this is not independent proof of account ownership. Media and any audience targeting require a separate choice. [8]

The experimental Page Push assistant only attempts candidate, exactly labelled plain-text controls on its recognized creation or admin routes. It presents current and proposed values before approval and does not select industry, size, company type, images, or the authority checkbox. It never clicks Create Page. For an existing editor or post, it may attempt a single unambiguous Save or Post inside the same form or dialog if that exact final action is shown in the review. Otherwise the final action remains manual. Signed-in LinkedIn behavior is **not yet verified**.

## YouTube channel

**Create a channel:** YouTube's documented business-channel flow requires choosing the Google/Brand Account, picture, name and handle, then Create channel. Account selection and creation are not automated by this build. [9]

- Channel name → `youtube.name`: **Hammurabi Coding Company LLC**.
- Handle → `youtube.handleSuggestion`: **@HammurabiCodingCompany**, subject to availability; approve a different handle if needed. YouTube limits name and handle changes, so review existing values carefully. [10]
- Profile picture → select an approved image. The correct Google/Brand Account has not been established.

**YouTube Studio → Customization → Profile:** Map the description to `youtube.description` and the public contact email to `youtube.email` (**hcc@hammurabicodingcompany.com**). The website is `youtube.website` (**https://hammurabi.click/**); YouTube's link editor also asks for a link title, so choose and review that title and any link ordering. Banner, picture, watermark, translations, pronouns and Home-tab sections require separate assets or choices. The documented final control for profile changes is PUBLISH. [10] [11]

The experimental Page Push assistant recognizes only candidate plain-text name, handle, description and contact-email fields on a narrowly scoped Studio channel-editing route. It shows both current and proposed values and may attempt a single unambiguous Publish within the same form or dialog if it is listed for approval. Links, images, translations and unsupported controls remain manual. Signed-in YouTube Studio behavior is **not yet verified**.

## Approval and limits

Each review is tied to one tab, URL, plan instance and the controls and values present when it was prepared. Changing the tab, account identity, a target field or its element invalidates or blocks the review. An approval is consumed before writing and is not retried automatically. If any field fails to stick, no planned final action is attempted. An attempted Save, Publish or Post is not proof of success; verify the platform before retrying. Sites can process entered values as soon as the approved action fills them.

The public documentation does not establish every DOM label or screen variant. The new LinkedIn and YouTube bindings use candidate labels and synthetic tests, not live captures. Unsupported or ambiguous controls are left for the user. No accounts were created, updated, or posted to during this research.

## References

[1]: https://m.facebook.com/help/104002523024878?locale2=en_US "Create a Facebook Page"
[2]: https://www.facebook.com/help/160672070698623 "Add information to your Facebook Page"
[3]: https://m.facebook.com/help/271607792873806?locale2=en_US "Change a Facebook Page name"
[4]: https://www.facebook.com/help/642707099175171 "Create Page posts and save drafts on Facebook"
[5]: https://www.linkedin.com/help/linkedin/answer/a543852 "Create a LinkedIn Page"
[6]: https://www.linkedin.com/help/linkedin/answer/a553372 "Complete your LinkedIn Page"
[7]: https://www.linkedin.com/help/linkedin/answer/a564346 "Edit your LinkedIn Page"
[8]: https://www.linkedin.com/help/linkedin/answer/a1660869 "Post as your LinkedIn Page"
[9]: https://support.google.com/youtube/answer/1646861?hl=en "Create a YouTube channel"
[10]: https://support.google.com/youtube/answer/2657964?hl=en&co=GENIE.Platform%3DDesktop "Manage your YouTube channel profile"
[11]: https://support.google.com/youtube/answer/3027950?hl=en "Channel customization"
