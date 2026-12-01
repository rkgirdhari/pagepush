import assert from "node:assert/strict";
import { test } from "node:test";
import { companyContent, mergeCompanyFacebook } from "../src/extension/company-content.ts";
import { checkPack, starterPack } from "../src/extension/packs.ts";

test("the company draft fills an empty Facebook pack with reviewable content", () => {
  const original = starterPack("standard");
  const result = mergeCompanyFacebook(original);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(original.page.name, "");
  assert.equal(result.pack.tier, "launch");
  assert.equal(result.pack.page.name, "Hammurabi Coding Company LLC");
  assert.equal(result.pack.contact?.website, "https://hammurabi.click/");
  assert.equal(result.pack.contact?.email, "hcc@hammurabicodingcompany.com");
  assert.ok((result.pack.page.bio?.length ?? 0) <= 101);
  assert.ok(result.pack.launchPost?.text);
  assert.equal(checkPack(result.pack).errors.length, 0);
});

test("the company draft preserves existing values and refuses other clients", () => {
  const existing = starterPack("launch");
  existing.page.name = "Hammurabi Coding Company LLC";
  existing.page.categories = ["Existing category"];
  existing.page.bio = "Existing bio";
  existing.contact!.website = "https://example.test";
  existing.contact!.phone = "+1 715 555 0123";
  existing.launchPost = { text: "Existing post" };
  const merged = mergeCompanyFacebook(existing);
  assert.equal(merged.ok, true);
  if (!merged.ok) return;
  assert.equal(merged.pack.page.bio, "Existing bio");
  assert.deepEqual(merged.pack.page.categories, ["Existing category"]);
  assert.equal(merged.pack.contact?.website, "https://example.test");
  assert.equal(merged.pack.contact?.phone, "+1 715 555 0123");
  assert.equal(merged.pack.launchPost?.text, "Existing post");
  existing.page.name = "A different client";
  assert.equal(mergeCompanyFacebook(existing).ok, false);
});

test("an unnamed pack with existing business facts is not assumed to be this company", () => {
  const pack = starterPack("standard");
  pack.contact!.email = "other@example.test";
  const result = mergeCompanyFacebook(pack);
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.message, /unnamed pack/);
});

test("LinkedIn and YouTube copy is present and proposed identifiers are not claimed as verified", () => {
  assert.match(companyContent.linkedin.about, /CRUCIBLE/);
  assert.ok(companyContent.linkedin.tagline);
  assert.match(companyContent.youtube.description, /implementation/);
  assert.equal(companyContent.youtube.handleSuggestion, "@HammurabiCodingCompany");
});
