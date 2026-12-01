// Personal, review-first AI drafting. This module never writes to Facebook.
import { assessFacebook, draftFacebookCopy, facebookFacts, type FacebookPack } from "../browser.ts";
import { applyBrief, BRIEF_PATHS, extractBrief, parseBrief, type BriefFields, type BriefKey } from "../draft/brief.ts";
import type { CopyRunner } from "../draft/copy.ts";
import { readPath, tierFields } from "./packs.ts";

export const PERSONAL_PAGE_NAME = "Hammurabi Coding Company LLC";
export const PERSONAL_FACTS_LIMIT = 100_000;

export type PersonalDraftResult =
  | { ok: true; pack: FacebookPack; source: "ollama"; warnings: string[] }
  | { ok: false; message: string };

/**
 * Existing values are preserved except the bio and launch post, which the user explicitly asks the
 * AI to draft. Unknown contact information and hours are never inferred from the company name.
 */
export async function personalDraft(existing: FacebookPack, notes: string, runner: CopyRunner): Promise<PersonalDraftResult> {
  if (notes.length > PERSONAL_FACTS_LIMIT) return { ok: false, message: "The optional business notes are too long. Use at most 100,000 characters." };
  if (assessFacebook(existing).some((item) => item.code === "secret")) {
    return { ok: false, message: "Remove credential-like values from the pack before using AI. Nothing was sent to the model." };
  }
  const pack = structuredClone(existing);
  pack.tier = "launch";
  pack.page.name = pack.page.name.trim() || PERSONAL_PAGE_NAME;
  pack.launchPost ??= { text: "" };
  const facts = [`Business name: ${pack.page.name}`, facebookFacts(pack), notes.trim()].filter(Boolean).join("\n");
  const extracted = await extractBrief(facts, runner);
  const secret = extracted.issues.find((item) => item.code === "secret");
  if (secret) return { ok: false, message: "The business notes appear to contain credentials. Remove them; nothing was sent to the model." };
  if (!extracted.usedModel) return { ok: false, message: "The local AI could not prepare the business details. Check the model and try again." };

  // Only populate missing facts. A suggestion is always shown in the final review and Facebook
  // itself must offer an exact category option. Do not replace existing addresses or contact data.
  const missing: BriefFields = {};
  const exact = parseBrief(facts);
  const exactFacts: BriefKey[] = ["website", "phone", "email", "streetAddress", "city", "zip", "hours", "actionButtonUrl"];
  const keys = new Set([...Object.keys(extracted.fields), ...Object.keys(exact)] as BriefKey[]);
  for (const key of keys) {
    const proposed = exactFacts.includes(key) ? exact[key] : extracted.fields[key];
    if (proposed == null) continue;
    const current = readPath(pack, BRIEF_PATHS[key]);
    const emptyHours = key === "hours" && !pack.hours?.mode?.trim();
    const empty = current == null || current === "" || (Array.isArray(current) && current.length === 0) || emptyHours;
    if (empty) (missing as Record<string, unknown>)[key] = proposed;
  }
  const candidate = applyBrief(pack, missing, tierFields("launch")).pack;
  if (!candidate.page.categories.length) {
    return { ok: false, message: "The AI could not suggest a Page category. Add a short business description or select a category in the pack, then try again." };
  }
  const drafted = await draftFacebookCopy(candidate, runner);
  if (drafted.source !== "ollama" || !drafted.bio || !drafted.launchPost) {
    return { ok: false, message: "The AI could not produce usable, grounded bio and launch-post drafts. Add business facts or try another local model; the pack was not changed." };
  }
  candidate.page.bio = drafted.bio;
  candidate.launchPost = { text: drafted.launchPost };
  return {
    ok: true,
    pack: candidate,
    source: drafted.source,
    warnings: [...extracted.issues, ...drafted.issues].map((item) => item.message),
  };
}
