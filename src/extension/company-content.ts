// Prepared company content is static local data, not a network request or an auto-publish action.
import content from "../../content/hammurabi-social.json" with { type: "json" };
import type { FacebookPack } from "../browser.ts";

export const companyContent = content;

export type CompanyMerge =
  | { ok: true; pack: FacebookPack; added: string[] }
  | { ok: false; message: string };

/** Fill empty company fields only. Never mix this company's data into another named client's pack. */
export function mergeCompanyFacebook(existing: FacebookPack): CompanyMerge {
  const existingName = existing.page.name.trim();
  if (existingName && !/^hammurabi\s+coding\s+company\s*,?\s*llc$/i.test(existingName)) {
    return { ok: false, message: "This pack belongs to a different Page. Start a separate Hammurabi pack before loading company content." };
  }
  const hasUnnamedContent = existing.page.categories.some((item) => item.trim()) || Boolean(existing.page.bio?.trim())
    || Object.values(existing.contact ?? {}).some((value) => value?.trim())
    || Boolean(existing.hours?.mode?.trim()) || Object.values(existing.hours?.schedule ?? {}).some((value) => value?.trim())
    || Boolean(existing.cta?.type?.trim() || existing.cta?.url?.trim() || existing.launchPost?.text?.trim());
  if (!existingName && hasUnnamedContent) {
    return { ok: false, message: "This unnamed pack already has content. Name it Hammurabi Coding Company LLC if it belongs to your company, or start a separate pack." };
  }
  const pack = structuredClone(existing);
  const added: string[] = [];
  if (pack.tier !== "launch") { pack.tier = "launch"; added.push("Full Launch + Post tier"); }
  if (!existingName) { pack.page.name = content.facebook.name; added.push("Page name"); }
  if (!pack.page.categories.some((item) => item.trim())) { pack.page.categories = [content.facebook.categorySuggestion]; added.push("suggested category"); }
  if (!pack.page.bio?.trim()) { pack.page.bio = content.facebook.bio; added.push("bio"); }
  pack.contact ??= {};
  if (!pack.contact.website?.trim()) { pack.contact.website = content.facebook.website; added.push("website"); }
  if (!pack.contact.email?.trim()) { pack.contact.email = content.facebook.email; added.push("email"); }
  if (!pack.launchPost?.text?.trim()) { pack.launchPost = { text: content.facebook.launchPost }; added.push("launch post"); }
  return { ok: true, pack, added };
}
