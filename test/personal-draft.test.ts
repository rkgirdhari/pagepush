import assert from "node:assert/strict";
import { test } from "node:test";
import { personalDraft, PERSONAL_PAGE_NAME } from "../src/extension/personal-draft.ts";
import { starterPack } from "../src/extension/packs.ts";
import type { CopyRunner } from "../src/draft/copy.ts";

function model(): CopyRunner & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async complete(input) {
      calls.push(input.user);
      if (calls.length % 2 === 1) return { ok: true, text: JSON.stringify({ categories: ["Software Company"] }) };
      return { ok: true, text: JSON.stringify({
        bio: "Hammurabi Coding Company LLC shares coding updates.",
        launchPost: "Welcome to Hammurabi Coding Company LLC. Follow our page for coding updates.",
      }) };
    },
  };
}

test("personal AI creates a reviewable company draft without inventing contact or hours", async () => {
  const pack = starterPack("standard");
  const original = structuredClone(pack);
  const runner = model();
  const result = await personalDraft(pack, "", runner);
  assert.equal(result.ok, true, result.ok ? "" : result.message);
  if (!result.ok) return;
  assert.equal(result.pack.page.name, PERSONAL_PAGE_NAME);
  assert.deepEqual(result.pack.page.categories, ["Software Company"]);
  assert.match(result.pack.page.bio!, /Hammurabi/);
  assert.match(result.pack.launchPost!.text, /Hammurabi/);
  assert.equal(result.pack.tier, "launch");
  assert.equal(result.pack.contact?.website, "");
  assert.equal(result.pack.hours?.mode, "");
  assert.equal(result.source, "ollama");
  assert.deepEqual(pack, original, "the original pack is not mutated");
  assert.equal(runner.calls.length, 2);
});

test("personal drafting preserves existing contact details over conflicting business notes", async () => {
  const pack = starterPack("standard");
  pack.page.name = PERSONAL_PAGE_NAME;
  pack.page.categories = ["Software Company"];
  pack.contact!.email = "hello@existing.example";
  const result = await personalDraft(pack, "Email: new@example.com", model());
  assert.equal(result.ok, true, result.ok ? "" : result.message);
  if (!result.ok) return;
  assert.equal(result.pack.contact?.email, "hello@existing.example");
});

test("credential-like notes are never sent to the model", async () => {
  const runner = model();
  const result = await personalDraft(starterPack("standard"), "password: do-not-share", runner);
  assert.equal(result.ok, false);
  assert.equal(runner.calls.length, 0);
  assert.match(!result.ok ? result.message : "", /credentials/i);
});

test("model failure does not silently substitute a claimed AI draft or change the pack", async () => {
  const pack = starterPack("standard");
  const old = structuredClone(pack);
  const runner: CopyRunner = { complete: async () => ({ ok: false, code: "runtime", message: "model down" }) };
  const result = await personalDraft(pack, "", runner);
  assert.equal(result.ok, false);
  assert.deepEqual(pack, old);
});


test("model-inferred hours are not treated as supplied business facts", async () => {
  let calls = 0;
  const runner: CopyRunner = { async complete() {
    calls += 1;
    return { ok: true, text: JSON.stringify(calls === 1
      ? { categories: ["Software Company"], hours: { mode: "Open on selected hours", schedule: { monday: "09:00-17:00" } } }
      : { bio: "Hammurabi Coding Company LLC shares coding updates.", launchPost: "Welcome to Hammurabi Coding Company LLC. Follow our page for coding updates." }) };
  } };
  const result = await personalDraft(starterPack("standard"), "The company has 9 projects in progress.", runner);
  assert.equal(result.ok, true, result.ok ? "" : result.message);
  if (!result.ok) return;
  assert.equal(result.pack.hours?.mode, "", "a number elsewhere in the notes is not an hours schedule");
});
