import assert from "node:assert/strict";
import { test } from "node:test";
import { Window } from "happy-dom";
import { companyContent } from "../src/extension/company-content.ts";
import { createSocialController } from "../src/extension/social-controller.ts";
import type { SocialScreen } from "../src/extension/social-fields.ts";

const LINKEDIN = "https://www.linkedin.com/company/example/admin/edit/";
const YOUTUBE = "https://studio.youtube.com/channel/UCexample/editing";

function fixture(url = LINKEDIN, extra = "") {
  const window = new Window({ url });
  const doc = window.document as unknown as Document;
  doc.body.innerHTML = `<h1>Hammurabi Coding Company LLC</h1><form>
    <label for="name">Name</label><input id="name" value="Existing company name">
    <label for="website">Website</label><input id="website" type="url" value="https://old.example/">
    <label for="tagline">Tagline</label><input id="tagline" value="Old tagline">
    <label for="about">Description</label><textarea id="about">Old description</textarea>
    ${extra}<button id="save" type="button">Save</button>
  </form>`;
  const location = { href: url };
  const controller = createSocialController({ document: doc, location, settleMs: 5 });
  let clicks = 0;
  doc.getElementById("save")!.addEventListener("click", () => { clicks += 1; });
  return { doc, window, location, controller, get clicks() { return clicks; } };
}

async function plan(f: ReturnType<typeof fixture>, screen: SocialScreen = "linkedin-edit") {
  const reply = await f.controller.handle({ type: "pagepush-social:plan", screen });
  assert.ok(reply.ok && reply.plan);
  return reply;
}

test("LinkedIn review is read-only, displays old values, and one approval attempts only the scoped Save", async () => {
  const f = fixture();
  const reply = await plan(f);
  assert.deepEqual(reply.plan!.errors, []);
  assert.equal(reply.previous!.tagline, "Old tagline");
  assert.equal((f.doc.getElementById("tagline") as HTMLInputElement).value, "Old tagline");
  assert.equal(f.clicks, 0);
  assert.equal(reply.plan!.actions.filter((a) => a.phase === "commit").length, 1);
  const wrong = await f.controller.handle({ type: "pagepush-social:apply", planHash: "wrong" });
  assert.equal(wrong.ok, false);
  assert.equal(f.clicks, 0);
  const result = await f.controller.handle({ type: "pagepush-social:apply", planHash: reply.plan!.planHash });
  assert.ok(result.ok);
  assert.equal(result.finalAttempted, "Save");
  assert.equal((f.doc.getElementById("tagline") as HTMLInputElement).value, companyContent.linkedin.tagline);
  assert.equal((f.doc.getElementById("about") as HTMLTextAreaElement).value, companyContent.linkedin.about);
  assert.equal(f.clicks, 1);
  const duplicate = await f.controller.handle({ type: "pagepush-social:apply", planHash: reply.plan!.planHash });
  assert.equal(duplicate.ok, false);
  assert.equal(f.clicks, 1);
});

test("another account, an unrelated site, and sign-in forms are refused without writes", async () => {
  for (const scenario of ["identity", "site", "password"] as const) {
    const f = fixture(scenario === "site" ? "https://example.com/company/example/admin/edit/" : LINKEDIN);
    if (scenario === "identity") f.doc.querySelector("h1")!.textContent = "Another company";
    if (scenario === "password") f.doc.body.insertAdjacentHTML("beforeend", "<input type='password'>");
    const reply = await plan(f);
    assert.ok(reply.plan!.errors.length, scenario);
    const result = await f.controller.handle({ type: "pagepush-social:apply", planHash: reply.plan!.planHash });
    assert.equal(result.ok, false);
    assert.equal(f.clicks, 0);
    assert.equal((f.doc.getElementById("tagline") as HTMLInputElement).value, "Old tagline");
  }
});

test("duplicate, hidden, and readonly controls fail closed", async () => {
  for (const scenario of ["duplicate", "hidden", "readonly"] as const) {
    const f = fixture();
    if (scenario === "duplicate") f.doc.querySelector("form")!.insertAdjacentHTML("beforeend", '<label for="other">Tagline</label><input id="other">');
    if (scenario === "hidden") f.doc.getElementById("tagline")!.setAttribute("hidden", "");
    if (scenario === "readonly") f.doc.getElementById("tagline")!.setAttribute("readonly", "");
    const reply = await plan(f);
    assert.ok(reply.plan!.errors.length, scenario);
    const result = await f.controller.handle({ type: "pagepush-social:apply", planHash: reply.plan!.planHash });
    assert.equal(result.ok, false);
    assert.equal(f.clicks, 0);
  }
});

test("changed, replaced, or navigated targets invalidate approval", async () => {
  for (const scenario of ["edit", "replace", "navigation", "captcha"] as const) {
    const f = fixture();
    const reply = await plan(f);
    const tagline = f.doc.getElementById("tagline") as HTMLInputElement;
    if (scenario === "edit") tagline.value = "Changed after review";
    if (scenario === "replace") tagline.replaceWith(tagline.cloneNode(true));
    if (scenario === "navigation") f.location.href = "https://www.linkedin.com/company/other/admin/";
    if (scenario === "captcha") f.doc.body.insertAdjacentHTML("beforeend", '<div class="g-recaptcha"></div>');
    const result = await f.controller.handle({ type: "pagepush-social:apply", planHash: reply.plan!.planHash });
    assert.equal(result.ok, false, scenario);
    assert.equal(f.clicks, 0);
    assert.equal((f.doc.getElementById("website") as HTMLInputElement).value, "https://old.example/");
  }
});

test("an unconfirmed field prevents the final action", async () => {
  const f = fixture();
  const tagline = f.doc.getElementById("tagline") as HTMLInputElement;
  tagline.addEventListener("input", () => { tagline.value = "Rejected by platform"; });
  const reply = await plan(f);
  const result = await f.controller.handle({ type: "pagepush-social:apply", planHash: reply.plan!.planHash });
  assert.ok(result.ok);
  assert.ok(result.unconfirmed!.length > 0);
  assert.equal(result.finalAttempted, undefined);
  assert.equal(f.clicks, 0);
});

test("a button outside the form or multiple Save buttons is not automatically clicked", async () => {
  for (const scenario of ["outside", "ambiguous", "unmapped-required"] as const) {
    const f = fixture();
    const form = f.doc.querySelector("form")!;
    if (scenario === "outside") f.doc.body.append(f.doc.getElementById("save")!);
    if (scenario === "ambiguous") form.insertAdjacentHTML("beforeend", '<button type="button">Save</button>');
    if (scenario === "unmapped-required") form.insertAdjacentHTML("beforeend", '<label for="size">Size</label><input id="size" required>');
    const reply = await plan(f);
    assert.equal(reply.plan!.actions.some((a) => a.phase === "commit"), false, scenario);
    const result = await f.controller.handle({ type: "pagepush-social:apply", planHash: reply.plan!.planHash });
    assert.ok(result.ok);
    assert.equal(result.finalAttempted, undefined);
    assert.equal(f.clicks, 0);
  }
});

test("LinkedIn creation never clicks Create page or accepts an authority checkbox", async () => {
  const f = fixture("https://www.linkedin.com/company/setup/new/");
  const button = f.doc.getElementById("save")!;
  button.textContent = "Create page";
  f.doc.querySelector("form")!.insertAdjacentHTML("beforeend", '<input id="authority" type="checkbox">');
  const reply = await plan(f, "linkedin-create");
  assert.equal(reply.plan!.actions.some((action) => action.phase === "commit"), false);
  const result = await f.controller.handle({ type: "pagepush-social:apply", planHash: reply.plan!.planHash });
  assert.ok(result.ok);
  assert.equal((f.doc.getElementById("authority") as HTMLInputElement).checked, false);
  assert.equal(f.clicks, 0);
});

test("YouTube Studio maps channel description and public email in an identified channel editor", async () => {
  const f = fixture(YOUTUBE);
  f.doc.querySelector("form")!.innerHTML = '<label for="description">Description</label><textarea id="description">Old</textarea><label for="email">Contact email</label><input id="email" type="email"><button type="button" id="publish">Publish</button>';
  let published = 0;
  f.doc.getElementById("publish")!.addEventListener("click", () => { published += 1; });
  const reply = await plan(f, "youtube-edit");
  assert.deepEqual(reply.plan!.errors, []);
  const result = await f.controller.handle({ type: "pagepush-social:apply", planHash: reply.plan!.planHash });
  assert.ok(result.ok);
  assert.equal((f.doc.getElementById("email") as HTMLInputElement).value, companyContent.youtube.email);
  assert.equal((f.doc.getElementById("description") as HTMLTextAreaElement).value, companyContent.youtube.description);
  assert.equal(result.finalAttempted, "Publish");
  assert.equal(published, 1);
});

test("a personal LinkedIn composer is refused even when the company name appears elsewhere", async () => {
  const f = fixture();
  f.doc.querySelector("form")!.innerHTML = '<h2>R. K. Girdhari</h2><label for="post">Post text</label><textarea id="post">Old post</textarea><button type="button" id="post-button">Post</button>';
  let clicks = 0;
  f.doc.getElementById("post-button")!.addEventListener("click", () => { clicks += 1; });
  const reply = await plan(f, "linkedin-post");
  assert.ok(reply.plan!.errors.some((item) => item.code === "identity"));
  assert.equal(reply.plan!.actions.length, 0);
  const result = await f.controller.handle({ type: "pagepush-social:apply", planHash: reply.plan!.planHash });
  assert.equal(result.ok, false);
  assert.equal((f.doc.getElementById("post") as HTMLTextAreaElement).value, "Old post");
  assert.equal(clicks, 0);
});

test("the company composer must retain its visible identity during the approved write", async () => {
  for (const scenario of ["correct", "changed", "hidden"] as const) {
    const f = fixture();
    f.doc.querySelector("form")!.innerHTML = '<h2 id="composer-identity">Hammurabi Coding Company LLC</h2><label for="post">Post text</label><textarea id="post">Old post</textarea><button type="button" id="post-button">Post</button>';
    let clicks = 0;
    f.doc.getElementById("post-button")!.addEventListener("click", () => { clicks += 1; });
    const reply = await plan(f, "linkedin-post");
    assert.deepEqual(reply.plan!.errors, []);
    if (scenario === "changed") f.doc.getElementById("composer-identity")!.textContent = "Personal account";
    if (scenario === "hidden") f.doc.getElementById("composer-identity")!.setAttribute("style", "display:none");
    const result = await f.controller.handle({ type: "pagepush-social:apply", planHash: reply.plan!.planHash });
    assert.equal(result.ok, scenario === "correct");
    assert.equal(clicks, scenario === "correct" ? 1 : 0);
    assert.equal((f.doc.getElementById("post") as HTMLTextAreaElement).value, scenario === "correct" ? companyContent.linkedin.openingPost : "Old post");
  }
});

test("stylesheet-hidden and disabled-ancestor fields are refused", async () => {
  for (const scenario of ["stylesheet", "fieldset", "aria"] as const) {
    const f = fixture();
    const tag = f.doc.getElementById("tagline")!;
    if (scenario === "stylesheet") {
      f.doc.head.insertAdjacentHTML("beforeend", "<style>.invisible { display: none; }</style>");
      tag.classList.add("invisible");
    }
    if (scenario === "fieldset") {
      const fieldset = f.doc.createElement("fieldset");
      fieldset.setAttribute("disabled", "");
      tag.replaceWith(fieldset); fieldset.append(tag);
    }
    if (scenario === "aria") f.doc.querySelector("form")!.setAttribute("aria-disabled", "true");
    const reply = await plan(f);
    assert.ok(reply.plan!.errors.length, scenario);
    const result = await f.controller.handle({ type: "pagepush-social:apply", planHash: reply.plan!.planHash });
    assert.equal(result.ok, false);
    assert.equal(f.clicks, 0);
  }
});

test("an identity or final-control change during writing stops remaining mutations and Save", async () => {
  for (const scenario of ["identity", "hidden-button", "duplicate-button"] as const) {
    const f = fixture();
    const first = f.doc.getElementById("name") as HTMLInputElement;
    first.addEventListener("input", () => {
      if (scenario === "identity") f.doc.querySelector("h1")!.textContent = "Another company";
      if (scenario === "hidden-button") f.doc.getElementById("save")!.setAttribute("style", "display:none");
      if (scenario === "duplicate-button") f.doc.querySelector("form")!.insertAdjacentHTML("beforeend", '<button type="button">Save</button>');
    });
    const reply = await plan(f);
    const result = await f.controller.handle({ type: "pagepush-social:apply", planHash: reply.plan!.planHash });
    assert.ok(!result.ok || Boolean(result.unconfirmed?.length), scenario);
    assert.equal((f.doc.getElementById("website") as HTMLInputElement).value, "https://old.example/");
    assert.equal(f.clicks, 0);
    const retry = await f.controller.handle({ type: "pagepush-social:apply", planHash: reply.plan!.planHash });
    assert.equal(retry.ok, false);
  }
});

test("moving reviewed controls to another form invalidates the approval", async () => {
  const f = fixture();
  const reply = await plan(f);
  const oldForm = f.doc.querySelector("form")!;
  const newForm = f.doc.createElement("form");
  while (oldForm.firstChild) newForm.append(oldForm.firstChild);
  oldForm.replaceWith(newForm);
  const result = await f.controller.handle({ type: "pagepush-social:apply", planHash: reply.plan!.planHash });
  assert.equal(result.ok, false);
  assert.equal((f.doc.getElementById("tagline") as HTMLInputElement).value, "Old tagline");
  assert.equal(f.clicks, 0);
});
