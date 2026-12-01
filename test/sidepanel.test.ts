// Drives the real bundled side panel (dist-equivalent esbuild output) in happy-dom against a
// content controller on the Facebook fixture, through a stub of the chrome APIs it uses.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import * as esbuild from "esbuild";
import { Window } from "happy-dom";
import { createController } from "../src/extension/controller.ts";
import { companyContent } from "../src/extension/company-content.ts";
import type { ContentEvent, PanelRequest } from "../src/extension/messages.ts";
import { STORAGE_KEY } from "../src/extension/storage.ts";
import { countClicks, facebookDoc, PAGE_URL } from "./facebook-helpers.ts";

const TAB = 7;
let bundled: string | null = null;

async function panelCode(): Promise<string> {
  if (bundled) return bundled;
  const result = await esbuild.build({
    entryPoints: ["src/extension/sidepanel.ts"],
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    target: ["chrome120"],
    logLevel: "silent",
  });
  bundled = result.outputFiles[0]!.text;
  return bundled;
}

type Listener = (...args: never[]) => unknown;

interface Harness {
  panel: Document;
  window: Window;
  page: Document;
  local: Record<string, unknown>;
  syncWrites: number;
  clipboard: string[];
  setTab(tab: { id: number; url: string } | null): void;
  breakConnection(message: string | null): void;
  pushEvent(event: ContentEvent): void;
  type(id: string, value: string): void;
  click(id: string): Promise<void>;
  tick(times?: number): Promise<void>;
  banner(): string;
}

async function harness(options: { pageView?: "page" | "profile"; captcha?: boolean; fetch?: (url: string, init?: { method?: string; body?: string }) => Promise<unknown> } = {}): Promise<Harness> {
  const page = facebookDoc({ view: options.pageView ?? "page", captcha: options.captcha });
  const controller = createController({ document: page, location: { href: PAGE_URL }, notify: () => undefined, watchDialogs: false });
  const window = new Window({ url: "chrome-extension://pagepush/sidepanel.html" });
  const html = readFileSync("src/extension/sidepanel.html", "utf8");
  const head = /<head>([\s\S]*)<\/head>/.exec(html)![1]!;
  const body = /<body>([\s\S]*)<\/body>/.exec(html)![1]!.replace(/<script[\s\S]*?<\/script>/g, "");
  window.document.head.innerHTML = head;
  window.document.body.innerHTML = body;
  const panel = window.document as unknown as Document;
  // No real network in tests: Ollama is "not running" unless a test scripts it.
  (window as unknown as { fetch: unknown }).fetch = options.fetch ?? (async () => { throw new TypeError("Failed to fetch"); });

  const local: Record<string, unknown> = {};
  let tab: { id: number; url: string; active: boolean } | null = { id: TAB, url: PAGE_URL, active: true };
  let broken: string | null = null;
  const runtimeListeners: Listener[] = [];
  const clipboard: string[] = [];
  const state = { syncWrites: 0, inflight: 0 };

  const chrome = {
    storage: {
      local: {
        get: async (key: string) => (key in local ? { [key]: structuredClone(local[key]) } : {}),
        set: async (items: Record<string, unknown>) => { Object.assign(local, structuredClone(items)); },
        clear: async () => { for (const key of Object.keys(local)) delete local[key]; },
      },
      sync: new Proxy({}, { get: () => () => { state.syncWrites += 1; throw new Error("sync must never be used"); } }),
    },
    tabs: {
      query: async () => (tab ? [tab] : []),
      sendMessage: async (tabId: number, request: PanelRequest) => {
        if (broken) throw new Error(broken);
        assert.equal(tabId, TAB);
        state.inflight += 1;
        try {
          return structuredClone(await controller.handle(structuredClone(request)));
        } finally {
          state.inflight -= 1;
        }
      },
      onActivated: { addListener: () => undefined },
      onRemoved: { addListener: () => undefined },
      onUpdated: { addListener: () => undefined },
    },
    runtime: { onMessage: { addListener: (fn: Listener) => runtimeListeners.push(fn) } },
  };
  const navigator = { clipboard: { writeText: async (text: string) => { clipboard.push(text); } } };

  new Function("chrome", "document", "window", "navigator", await panelCode())(chrome, panel, window, navigator);

  const h: Harness = {
    panel,
    window,
    page,
    local,
    get syncWrites() { return state.syncWrites; },
    clipboard,
    setTab(next) { tab = next ? { ...next, active: true } : null; },
    breakConnection(message) { broken = message; },
    pushEvent(event) {
      for (const fn of runtimeListeners) (fn as (m: unknown, s: unknown) => void)(event, { tab: { id: TAB } });
    },
    type(id, value) {
      const el = panel.getElementById(id) as HTMLInputElement;
      el.value = value;
      el.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
    },
    async click(id) {
      (panel.getElementById(id) as HTMLButtonElement).click();
      await h.tick(6);
    },
    async tick(times = 3) {
      // Drafts and commits wait for the page to settle, so let in-flight page messages finish first.
      const pass = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
      for (let i = 0; i < times; i += 1) await pass();
      for (let guard = 0; state.inflight > 0 && guard < 2000; guard += 1) await pass();
      for (let i = 0; i < times; i += 1) await pass();
    },
    banner() {
      return `${panel.getElementById("banner-title")!.textContent} ${panel.getElementById("banner-detail")!.textContent}`.trim();
    },
  };
  await h.tick(6);
  return h;
}

function fillLaunchPack(h: Harness): void {
  const launch = h.panel.querySelector("input[name='tier'][value='launch']") as HTMLInputElement;
  launch.checked = true;
  launch.dispatchEvent(new h.window.Event("change", { bubbles: true }) as unknown as Event);
  h.type("page-name", "Northline Studio");
  h.type("category-0", "Software Company");
  h.type("bio", "Retainer-hour tracking for small agencies.");
  h.type("website", "https://northline.example");
  h.type("phone", "+1 503 555 0142");
  h.type("email", "hello@northline.example");
  h.type("address", "211 SE Ankeny St");
  h.type("city", "Portland, Oregon");
  h.type("zip", "97214");
  h.type("hours-mode", "Always open");
  h.type("cta-type", "Book now");
  h.type("cta-url", "https://northline.example/book");
  h.type("launch-post", "Northline Studio is open.");
  h.type("media-profile", "optional");
  h.type("media-cover", "optional");
}

function disabled(h: Harness, id: string): boolean {
  return (h.panel.getElementById(id) as HTMLButtonElement).disabled;
}

test("the side panel runs Plan → Draft → Approve & Commit and gates commit on the reviewed tick and pack edits", async () => {
  const h = await harness();
  const clicks = countClicks(h.page, ["fb-save", "fb-cta-save", "fb-post"]);
  fillLaunchPack(h);
  await h.tick();
  assert.equal(h.panel.querySelector("[data-counter='page.name']")!.textContent, "16 / 75");
  assert.match(h.panel.getElementById("offer")!.textContent!, /\$50/);
  assert.equal(h.panel.getElementById("launch-post")!.closest("fieldset")!.hidden, false);

  await h.click("plan");
  assert.match(h.banner(), /^Planned\./);
  assert.equal(h.panel.getElementById("inspector")!.hidden, false);
  assert.ok(h.panel.querySelectorAll("#plan-actions tr").length >= 12);
  assert.match(h.panel.getElementById("plan-deferred")!.textContent!, /Page name — Page creation form/);
  assert.equal(disabled(h, "draft"), false);
  assert.equal(disabled(h, "commit"), true);

  await h.click("draft");
  assert.match(h.banner(), /^Drafted\./);
  assert.equal((h.page.getElementById("fb-website") as HTMLInputElement).value, "https://northline.example");
  assert.equal(h.page.getElementById("fb-composer")!.textContent, "Northline Studio is open.");
  assert.deepEqual(clicks, { "fb-save": 0, "fb-cta-save": 0, "fb-post": 0 });
  assert.equal(disabled(h, "commit"), true);
  assert.match(h.panel.getElementById("reasons")!.textContent!, /I read every drafted field/);

  const reviewed = h.panel.getElementById("check-reviewed") as HTMLInputElement;
  reviewed.checked = true;
  reviewed.dispatchEvent(new h.window.Event("change", { bubbles: true }) as unknown as Event);
  await h.tick();
  assert.equal(disabled(h, "commit"), false);

  h.type("bio", "Edited after planning.");
  await h.tick();
  assert.equal(disabled(h, "commit"), true, "editing the pack disables commit at once");
  assert.match(h.panel.getElementById("reasons")!.textContent!, /pack changed after planning/);
  h.type("bio", "Retainer-hour tracking for small agencies.");
  await h.tick();
  assert.equal(disabled(h, "commit"), false, "the approved pack is back");

  await h.click("commit");
  assert.equal(h.banner(), "Attempted: Save, Post, Save. Facebook success is unverified. Check the page directly; do not retry blindly.");
  assert.equal(h.panel.getElementById("banner")!.dataset.tone, "warn");
  assert.deepEqual(clicks, { "fb-save": 1, "fb-cta-save": 1, "fb-post": 1 });
  assert.equal(disabled(h, "commit"), true);
  assert.equal(h.panel.getElementById("progress-card")!.hidden, false);
  assert.match(h.panel.getElementById("reasons")!.textContent!, /already attempted.*Check Facebook/);
  assert.match(h.panel.getElementById("plan-context")!.textContent!, /attempted \/ unverified/);
  assert.match(h.panel.getElementById("progress")!.textContent!, /Attempted \/ unverified/);
  assert.equal(h.panel.querySelectorAll("#progress [data-kind='committed']").length, 0);
  assert.equal(h.panel.getElementById("receipt-summary")!.textContent, "1 approval: 1 attempted / unverified.");
  assert.match(h.panel.getElementById("receipt-safety")!.textContent!, /Previous client records are archived locally.*Clear All targets archives too/);

  await h.tick();
  await new Promise((resolve) => setTimeout(resolve, 350));
  const saved = h.local[STORAGE_KEY] as { pack: { page: { name: string } }; progress: { status: string }[]; receipts: { outcome: string; committed: unknown[]; attempted?: unknown[] }[] };
  assert.equal(saved.pack.page.name, "Northline Studio");
  assert.ok(saved.progress.length > 0);
  assert.ok(saved.progress.every((entry) => entry.status === "attempted"));
  assert.equal(saved.receipts[0]!.outcome, "attempted");
  assert.deepEqual(saved.receipts[0]!.committed, []);
  assert.ok(saved.receipts[0]!.attempted!.length > 0);
  assert.equal(h.syncWrites, 0, "chrome.storage.sync is never touched");
});

test("drift reported by the page disables commit, and the copy-paste drawer copies a block", async () => {
  const h = await harness();
  fillLaunchPack(h);
  await h.click("plan");
  await h.click("draft");
  const reviewed = h.panel.getElementById("check-reviewed") as HTMLInputElement;
  reviewed.checked = true;
  reviewed.dispatchEvent(new h.window.Event("change", { bubbles: true }) as unknown as Event);
  await h.tick();
  assert.equal(disabled(h, "commit"), false);

  const planHash = h.panel.getElementById("plan-hash")!.textContent!;
  h.pushEvent({ type: "pagepush:drift", url: PAGE_URL, planHash, fields: ["phone"] });
  await h.tick();
  assert.equal(disabled(h, "commit"), true);
  assert.match(h.banner(), /A drafted field changed on the page/);
  assert.equal(h.panel.querySelector("#plan-actions [data-kind='drift']")?.textContent, "Drift");

  const copyBio = h.panel.querySelector("[data-copy='bio']") as HTMLButtonElement;
  copyBio.click();
  await h.tick();
  assert.deepEqual(h.clipboard, ["Retainer-hour tracking for small agencies."]);
});

test("non-Facebook tabs, a missing content script, and Business-Page refusals get clear banners", async () => {
  const h = await harness({ pageView: "profile" });
  fillLaunchPack(h);

  h.setTab({ id: TAB, url: "https://example.com/" });
  await h.click("plan");
  assert.match(h.banner(), /This tab is not Facebook/);

  h.setTab({ id: TAB, url: PAGE_URL });
  h.breakConnection("Could not establish connection. Receiving end does not exist.");
  (h.panel.getElementById("plan") as HTMLButtonElement).click();
  await new Promise((resolve) => setTimeout(resolve, 2200));
  assert.match(h.banner(), /not running in this tab yet.*Reload the Facebook tab/);

  h.breakConnection(null);
  await h.click("plan");
  assert.match(h.banner(), /Page Push refused this view/);
  assert.match(h.banner(), /Switch into that Business Page/);
  assert.equal(disabled(h, "draft"), true);
  assert.equal(disabled(h, "commit"), true);
});

test("Clear All Local Data needs a second click and then erases everything", async () => {
  const h = await harness();
  fillLaunchPack(h);
  await new Promise((resolve) => setTimeout(resolve, 350));
  assert.ok(h.local[STORAGE_KEY]);
  await h.click("clear");
  assert.ok(h.local[STORAGE_KEY], "first click only arms the button");
  await h.click("clear");
  assert.deepEqual(h.local, {});
  assert.equal((h.panel.getElementById("page-name") as HTMLInputElement).value, "");
  assert.match(h.banner(), /Local data cleared in this panel/);
  assert.equal(h.panel.getElementById("banner")!.dataset.tone, "warn");
  assert.match(h.banner(), /Another panel or an already-started write can restore data/);
  assert.match(h.banner(), /Downloaded files and Facebook data are not erased/);
  assert.match(h.banner(), /A Facebook action already dispatched may still finish; check Facebook directly/);
  assert.match(h.panel.getElementById("clear-warning")!.textContent!, /Erasure across panels is not guaranteed/);
});

test("version history saves locally and restoring invalidates a planned draft", async () => {
  const h = await harness();
  fillLaunchPack(h);
  await h.click("version-save");
  assert.match(h.panel.getElementById("version-status")!.textContent ?? "", /1 saved version/);
  h.type("bio", "A changed bio.");
  await h.click("plan");
  assert.equal(disabled(h, "draft"), false);
  const restore = h.panel.querySelector("#version-list button") as HTMLButtonElement;
  restore.click();
  await h.tick();
  assert.equal((h.panel.getElementById("bio") as HTMLTextAreaElement).value, "Retainer-hour tracking for small agencies.");
  assert.equal(disabled(h, "draft"), true);
  assert.equal(disabled(h, "commit"), true);
  assert.match(h.panel.getElementById("version-status")!.textContent ?? "", /2 saved versions/);
  assert.match(h.banner(), /Plan this view again/);
  await new Promise(resolve => setTimeout(resolve, 350));
  assert.equal((h.local[STORAGE_KEY] as { versions: unknown[] }).versions.length, 2);
  assert.equal(h.syncWrites, 0);
});

function ollamaStub(content: string) {
  const calls: string[] = [];
  const reply = (status: number, json: unknown) => ({ ok: status < 300, status, json: async () => json, text: async () => JSON.stringify(json), body: null });
  const fetch = async (url: string, init?: { method?: string; body?: string }) => {
    const path = new URL(url).pathname;
    calls.push(`${init?.method ?? "GET"} ${path}`);
    if (path === "/api/version") return reply(200, { version: "0.12.0" });
    if (path === "/api/tags") return reply(200, { models: [{ name: "qwen3:latest" }] });
    if (path === "/api/generate") return reply(200, { done: true });
    if (path === "/api/chat") return reply(200, { message: { content } });
    return reply(404, {});
  };
  return { fetch, calls };
}

test("Draft from facts works with Ollama stopped, fills the pack for review, and can be undone", async () => {
  const h = await harness();
  fillLaunchPack(h);
  h.type("bio", "");
  h.type("launch-post", "");
  await h.click("offline-draft");
  const bio = (h.panel.getElementById("bio") as HTMLTextAreaElement).value;
  assert.equal(bio, "Northline Studio: Software Company in Portland, Oregon. https://northline.example");
  assert.match((h.panel.getElementById("launch-post") as HTMLTextAreaElement).value, /^Northline Studio is now on Facebook\.\n\n/);
  assert.match(h.banner(), /Read the drafted copy before planning/);
  assert.match(h.banner(), /Draft writes values into Facebook before final approval/);
  assert.match(h.panel.getElementById("ollama-status")!.textContent ?? "", /offline/);

  await h.click("copy-undo");
  assert.equal((h.panel.getElementById("bio") as HTMLTextAreaElement).value, "");
  assert.equal((h.panel.getElementById("launch-post") as HTMLTextAreaElement).value, "");
});

test("Draft Copy with Ollama when Ollama is not running says so and leaves the pack alone", async () => {
  const h = await harness();
  fillLaunchPack(h);
  await h.click("ollama-draft");
  assert.match(h.panel.getElementById("ollama-status")!.textContent ?? "", /not reachable at http:\/\/localhost:11434/);
  assert.equal((h.panel.getElementById("bio") as HTMLTextAreaElement).value, "Retainer-hour tracking for small agencies.");
  assert.match(h.banner(), /offline draft still works/);
});

test("Check / Load Model then Draft Copy with Ollama fills the pack, and a plan made earlier must be redone", async () => {
  const bio = "Northline Studio: retainer-hour tracking for small agencies in Portland, Oregon.";
  const { fetch, calls } = ollamaStub(JSON.stringify({ bio, launchPost: "Northline Studio is open. Book now: https://northline.example/book" }));
  const h = await harness({ fetch });
  fillLaunchPack(h);
  await h.click("plan");
  assert.equal(disabled(h, "draft"), false, "planned before drafting copy");

  await h.click("ollama-load");
  assert.match(h.panel.getElementById("ollama-status")!.textContent ?? "", /^Ready: qwen3:latest \(Ollama 0\.12\.0\)/);
  assert.deepEqual(calls, ["GET /api/version", "GET /api/tags", "POST /api/generate"]);

  await h.click("ollama-draft");
  assert.equal((h.panel.getElementById("bio") as HTMLTextAreaElement).value, bio);
  assert.match(h.panel.getElementById("ollama-status")!.textContent ?? "", /Drafted with qwen3:latest/);
  assert.equal(calls.at(-1), "POST /api/chat");
  assert.equal(disabled(h, "draft"), true, "the earlier plan no longer matches the pack");
  assert.equal(disabled(h, "commit"), true);
  assert.ok(Array.from(h.panel.querySelectorAll("#reasons li")).some((li) => /pack changed after planning/i.test(li.textContent ?? "")));
});


function personalOllama(post = "Welcome to Northline Studio. Follow our page for retainer-hour tracking updates.") {
  const calls: string[] = [];
  const fetch = async (url: string) => {
    const path = new URL(url).pathname;
    calls.push(path);
    let json: unknown;
    if (path === "/api/version") json = { version: "0.12.0" };
    else if (path === "/api/tags") json = { models: [{ name: "qwen3:latest" }] };
    else if (path === "/api/chat" && calls.filter((item) => item === path).length === 1) json = { message: { content: JSON.stringify({ categories: ["Software Company"] }) } };
    else if (path === "/api/chat") json = { message: { content: JSON.stringify({
      bio: "Northline Studio tracks retainer hours for small agencies.",
      launchPost: post,
    }) } };
    else throw new Error(`Unexpected ${path}`);
    return { ok: true, status: 200, json: async () => json, text: async () => JSON.stringify(json), body: null };
  };
  return { fetch, calls };
}

async function preparePersonalTest(post?: string) {
  const stub = personalOllama(post);
  const h = await harness({ fetch: stub.fetch });
  const clicks = countClicks(h.page, ["fb-save", "fb-cta-save", "fb-post"]);
  h.type("page-name", "Northline Studio");
  h.type("media-profile", "optional");
  h.type("media-cover", "optional");
  h.type("personal-facts", "Business name: Northline Studio\nCategory: Software Company\nAbout: Northline Studio tracks retainer hours for small agencies.");
  await h.click("personal-prepare");
  return { h, stub, clicks };
}

test("personal AI previews the exact output before any Facebook write and one approval applies it once", async () => {
  const { h, stub, clicks } = await preparePersonalTest();
  assert.equal(h.panel.getElementById("personal-review")!.hidden, false, h.panel.getElementById("personal-status")!.textContent ?? "");
  assert.match(h.panel.getElementById("personal-copy")!.textContent ?? "", /Northline Studio tracks retainer hours/);
  assert.match(h.panel.getElementById("personal-actions")!.textContent ?? "", /On approval.*Post/);
  assert.equal(h.page.getElementById("fb-composer")!.textContent, "", "preparing the review must not write to Facebook");
  assert.deepEqual(clicks, { "fb-save": 0, "fb-cta-save": 0, "fb-post": 0 });
  assert.equal(disabled(h, "personal-approve"), false, h.panel.getElementById("personal-reasons")!.textContent ?? "");
  await h.click("personal-approve");
  assert.match(h.page.getElementById("fb-composer")!.textContent ?? "", /Welcome to Northline Studio/);
  assert.equal(clicks["fb-post"], 1);
  assert.equal(disabled(h, "personal-approve"), true);
  await h.click("personal-approve");
  assert.equal(clicks["fb-post"], 1, "the approval is not replayed");
  assert.equal(stub.calls.filter((path) => path === "/api/chat").length, 2);
});

test("changing source facts or the generated pack invalidates personal approval", async () => {
  const first = await preparePersonalTest();
  assert.equal(disabled(first.h, "personal-approve"), false);
  first.h.type("personal-facts", "Different notes");
  assert.equal(first.h.panel.getElementById("personal-review")!.hidden, true);
  const second = await preparePersonalTest();
  assert.equal(disabled(second.h, "personal-approve"), false);
  second.h.type("bio", "Changed after the review was prepared.");
  assert.equal(disabled(second.h, "personal-approve"), true);
  assert.match(second.h.panel.getElementById("personal-reasons")!.textContent ?? "", /pack changed/i);
});


test("a personal AI response arriving after a pack edit is discarded and sends no second model request", async () => {
  let finish: ((value: unknown) => void) | undefined;
  let chats = 0;
  const reply = (json: unknown) => ({ ok: true, status: 200, json: async () => json, text: async () => JSON.stringify(json), body: null });
  const fetch = async (url: string): Promise<unknown> => {
    const path = new URL(url).pathname;
    if (path === "/api/version") return reply({ version: "0.12.0" });
    if (path === "/api/tags") return reply({ models: [{ name: "qwen3:latest" }] });
    chats += 1;
    return new Promise((resolve) => { finish = resolve; });
  };
  const h = await harness({ fetch });
  h.type("page-name", "Northline Studio");
  await h.click("personal-prepare");
  assert.ok(finish, "the first model call is waiting");
  h.type("bio", "My change while AI was running.");
  finish!(reply({ message: { content: JSON.stringify({ categories: ["Software Company"] }) } }));
  await h.tick(12);
  assert.equal(chats, 1);
  assert.equal((h.panel.getElementById("bio") as HTMLTextAreaElement).value, "My change while AI was running.");
  assert.equal(h.panel.getElementById("personal-review")!.hidden, true);
  assert.match(h.panel.getElementById("personal-status")!.textContent ?? "", /discarded/i);
});

test("the personal approval does not bypass a Facebook captcha", async () => {
  const stub = personalOllama();
  const h = await harness({ fetch: stub.fetch, captcha: true });
  const clicks = countClicks(h.page, ["fb-post"]);
  h.type("page-name", "Northline Studio");
  h.type("media-profile", "optional");
  h.type("media-cover", "optional");
  h.type("personal-facts", "Business name: Northline Studio\nCategory: Software Company\nAbout: Northline Studio tracks retainer hours for small agencies.");
  await h.click("personal-prepare");
  assert.equal(h.panel.getElementById("personal-review")!.hidden, false);
  assert.equal(disabled(h, "personal-approve"), true);
  assert.match(h.panel.getElementById("personal-reasons")!.textContent ?? "", /captcha/i);
  await h.click("personal-approve");
  assert.equal(clicks["fb-post"], 0);
  assert.equal(h.page.getElementById("fb-composer")!.textContent, "");
});


test("personal review shows the complete planned post, not a clipped preview", async () => {
  const post = `Welcome to Northline Studio. ${"Follow our page for retainer-hour tracking updates. ".repeat(7)}`.trim();
  const { h } = await preparePersonalTest(post);
  assert.equal(h.panel.getElementById("personal-review")!.hidden, false);
  assert.ok((h.panel.getElementById("personal-actions")!.textContent ?? "").includes(post), "the full proposed Facebook post is visible");
});


test("another screen can be reviewed from the existing pack without regenerating content", async () => {
  const { h, stub, clicks } = await preparePersonalTest();
  const originalBio = (h.panel.getElementById("bio") as HTMLTextAreaElement).value;
  await h.click("personal-replan");
  assert.equal(stub.calls.filter((path) => path === "/api/chat").length, 2, "replanning does not call AI again");
  assert.equal((h.panel.getElementById("bio") as HTMLTextAreaElement).value, originalBio);
  assert.equal(h.panel.getElementById("personal-review")!.hidden, false);
  assert.deepEqual(clicks, { "fb-save": 0, "fb-cta-save": 0, "fb-post": 0 });
  assert.equal(h.page.getElementById("fb-composer")!.textContent, "");
});


test("personal generation prefers the installed 4B model when the configured model is absent", async () => {
  const used: string[] = [];
  let chats = 0;
  const fetch = async (url: string, init?: { body?: string }) => {
    const path = new URL(url).pathname;
    let json: unknown;
    if (path === "/api/version") json = { version: "0.12.0" };
    else if (path === "/api/tags") json = { models: [{ name: "qwen3.5:latest" }, { name: "qwen3.5:4b-q4_K_M" }] };
    else if (path === "/api/chat") {
      used.push((JSON.parse(init?.body ?? "{}") as { model: string }).model);
      chats += 1;
      json = { message: { content: JSON.stringify(chats === 1 ? { categories: ["Software Company"] } : {
        bio: "Northline Studio tracks retainer hours for small agencies.",
        launchPost: "Welcome to Northline Studio. Follow our page for retainer-hour tracking updates.",
      }) } };
    } else throw new Error(`Unexpected ${path}`);
    return { ok: true, status: 200, json: async () => json, text: async () => JSON.stringify(json), body: null };
  };
  const h = await harness({ fetch });
  h.type("page-name", "Northline Studio");
  h.type("personal-facts", "Business name: Northline Studio\nCategory: Software Company\nAbout: Northline Studio tracks retainer hours for small agencies.");
  await h.click("personal-prepare");
  assert.deepEqual(used, ["qwen3.5:4b-q4_K_M", "qwen3.5:4b-q4_K_M"]);
});


test("company content is reviewable for all three platforms and Facebook loading saves a version first", async () => {
  const h = await harness();
  h.type("page-name", "Hammurabi Coding Company LLC");
  h.type("bio", "My existing company bio.");
  const pageWebsite = h.page.getElementById("fb-website") as HTMLInputElement;
  const websiteBefore = pageWebsite.value;
  assert.equal(h.panel.querySelectorAll("[data-company-platform]").length, 3);
  assert.ok(h.panel.querySelector("[data-company-platform='linkedin']")!.textContent!.includes(companyContent.linkedin.about));
  assert.match(h.panel.querySelector("[data-company-platform='youtube']")!.textContent!, /not checked or reserved/);
  const copy = h.panel.querySelector("[data-company-copy='youtube-description']") as HTMLButtonElement;
  copy.click();
  await h.tick();
  assert.equal(h.clipboard[0], companyContent.youtube.description);

  await h.click("company-load-facebook");
  assert.equal((h.panel.getElementById("bio") as HTMLTextAreaElement).value, "My existing company bio.");
  assert.equal((h.panel.getElementById("website") as HTMLInputElement).value, companyContent.facebook.website);
  assert.equal((h.panel.getElementById("launch-post") as HTMLTextAreaElement).value, companyContent.facebook.launchPost);
  assert.match(h.panel.getElementById("version-status")!.textContent!, /1 saved version/);
  assert.match(h.panel.getElementById("company-status")!.textContent!, /prior pack was saved/);
  assert.equal(pageWebsite.value, websiteBefore, "loading prepared content must not write to Facebook");

  (h.panel.querySelector("#version-list button") as HTMLButtonElement).click();
  await h.tick();
  assert.equal((h.panel.getElementById("bio") as HTMLTextAreaElement).value, "My existing company bio.");
  assert.equal((h.panel.getElementById("website") as HTMLInputElement).value, "", "restoring undoes the prepared content");
});

test("company content never mixes into another client's pack", async () => {
  const h = await harness();
  fillLaunchPack(h);
  await h.click("company-load-facebook");
  assert.match(h.panel.getElementById("company-status")!.textContent!, /different Page/);
  assert.equal((h.panel.getElementById("page-name") as HTMLInputElement).value, "Northline Studio");
  assert.equal((h.panel.getElementById("website") as HTMLInputElement).value, "https://northline.example");
  assert.match(h.panel.getElementById("version-status")!.textContent!, /No versions saved/);
});
