// Production side panel: pack manager, plan inspector, pre-flight checklist, the
// Plan → Draft → Approve & Commit controls, copy-paste fallback, and local-only storage.
// The approval rules live in panel-state.ts and the pack rules in packs.ts; this file wires them
// to the DOM, chrome.tabs, and chrome.storage.local.
import { DEFAULT_OLLAMA_MODEL, ollamaRunner, ollamaStatus, tierOffer, type FacebookPack, type FacebookTier } from "../browser.ts";
import { isContentEvent, type ContentEvent, type ContentReply, type PanelRequest } from "./messages.ts";
import {
  CTA_SUGGESTIONS,
  HOURS_MODES,
  WEEKDAYS,
  checkPack,
  cleanPack,
  counters,
  fieldById,
  pasteBlocks,
  packFingerprint,
  readPath,
  setPath,
  starterPack,
  tierFields,
} from "./packs.ts";
import {
  archiveRecords,
  bannerFor,
  commitReadiness,
  draftReadiness,
  editPack,
  initialState,
  invalidate,
  recordCommit,
  recordCommitRefused,
  recordDraft,
  recordDrift,
  replacePack,
  startSession,
  type Banner,
  type PanelState,
} from "./panel-state.ts";
import { load, saver } from "./storage.ts";
import { wireCopyPanel, type CopyPanel } from "./copy-panel.ts";
import { buildSprintReceipt, receiptFileName } from "./receipt.ts";
import { readVersions, restoreVersion, saveVersion } from "./version-history.ts";
import { personalDraft } from "./personal-draft.ts";
import { readBriefFile } from "./docfile.ts";
import { companyContent, mergeCompanyFacebook } from "./company-content.ts";
import { wireSocialPanel } from "./social-panel.ts";
import manifest from "../../manifest.json" with { type: "json" };

const FACEBOOK_TAB = /^https:\/\/([a-z0-9-]+\.)*facebook\.com\//i;
const RETRIES = 4;
const RETRY_MS = 600;

let state: PanelState = initialState();
let activeTabId: number | null = null;
let busy = false;
let clearing = false;
let starting = true;
let revision = 0;
let dataGeneration = 0;
let copyPanel: CopyPanel | undefined;
let personalPlanHash: string | null = null;
let personalFactsRevision = 0;
let personalDraftWarnings: string[] = [];
let socialPanel: ReturnType<typeof wireSocialPanel> | undefined;
const available = (): boolean => !clearing && !starting;
const store = saver(chrome.storage.local);

const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing #${id}`);
  return el as T;
};
const form = $<HTMLFormElement>("pack-form");
const planButton = $<HTMLButtonElement>("plan");
const draftButton = $<HTMLButtonElement>("draft");
const commitButton = $<HTMLButtonElement>("commit");

// ---------- setup ----------

function buildStaticControls(): void {
  buildCompanyContent();
  const mode = $<HTMLSelectElement>("hours-mode");
  mode.append(option("", "Not set"));
  for (const item of HOURS_MODES) mode.append(option(item, item));
  const schedule = $("schedule");
  for (const day of WEEKDAYS) {
    const label = document.createElement("label");
    label.htmlFor = `hours-${day}`;
    label.textContent = `${day[0]!.toUpperCase()}${day.slice(1)}`;
    const input = document.createElement("input");
    input.type = "text";
    input.id = `hours-${day}`;
    input.dataset.path = `hours.schedule.${day}`;
    input.placeholder = "9:00–17:00 or Closed";
    schedule.append(label, input);
  }
  const list = $("cta-types");
  for (const item of CTA_SUGGESTIONS) list.append(option(item, item));
  const summary = $("receipt-summary");
  const oldDescription = summary.nextElementSibling;
  if (oldDescription) oldDescription.textContent = "Receipts include the Page name, Facebook Page address or ID, plan hashes, times, tier, field names and checklist. Refusal messages may include additional page or client information. Review before sharing. Attempts do not confirm Facebook success; the checksum is not a signature.";
  const explanation = document.createElement("p");
  explanation.id = "receipt-safety"; explanation.className = "muted";
  explanation.textContent = "Actions are attempted, not verified by Facebook. Previous client records are archived locally when switching packs. Clear All targets archives too; see the local-data warning below.";
  summary.after(explanation);
  const archives = document.createElement("div"); archives.id = "receipt-archives";
  explanation.after(archives);
  const clearRecords = document.createElement("button");
  clearRecords.type = "button"; clearRecords.id = "receipt-clear"; clearRecords.textContent = "Clear current progress and receipts";
  archives.after(clearRecords);
  clearRecords.addEventListener("click", () => {
    if (!available() || busy) return;
    if (clearRecords.dataset.armed !== "true") {
      clearRecords.dataset.armed = "true"; clearRecords.textContent = "Click again to clear current progress and receipts";
      setTimeout(() => { clearRecords.dataset.armed = ""; clearRecords.textContent = "Clear current progress and receipts"; }, 5000);
      return;
    }
    clearRecords.dataset.armed = ""; clearRecords.textContent = "Clear current progress and receipts";
    commitState({ ...state, progress: [], receipts: [] });
    setBanner({ tone: "info", title: "Current progress and receipts cleared.", detail: "Earlier archives and saved pack versions remain. Clear All removes them too." });
  });
}

function option(value: string, text: string): HTMLOptionElement {
  const el = document.createElement("option");
  el.value = value;
  el.textContent = text;
  return el;
}

/** Prepared text is a local review/copy library; no platform is contacted here. */
function buildCompanyContent(): void {
  const f = companyContent.facebook, l = companyContent.linkedin, y = companyContent.youtube;
  const sections: { id: string; title: string; note: string; fields: [string, string, string][] }[] = [
    { id: "facebook", title: "Facebook Business Page", note: "Category is a suggestion; select an option Facebook actually offers.", fields: [
      ["name", "Page name", f.name], ["category", "Suggested category", f.categorySuggestion], ["bio", "Bio", f.bio],
      ["website", "Website", f.website], ["email", "Public contact email", f.email], ["post", "Opening post", f.launchPost],
    ] },
    { id: "linkedin", title: "LinkedIn Company Page", note: "The Page identifier and industry are suggestions, not checked for availability. Confirm company size and company type yourself.", fields: [
      ["name", "Company name", l.name], ["slug", "Suggested public Page identifier", l.publicSlugSuggestion], ["tagline", "Tagline", l.tagline],
      ["industry", "Suggested industry", l.industrySuggestion], ["location", "Company location to confirm", l.location],
      ["about", "About", l.about], ["website", "Website", l.website], ["post", "Opening post", l.openingPost],
    ] },
    { id: "youtube", title: "YouTube Channel", note: "The suggested handle is not checked or reserved. You must select your profile image and banner.", fields: [
      ["name", "Channel name", y.name], ["handle", "Suggested handle", y.handleSuggestion], ["description", "Channel description", y.description],
      ["website", "Website", y.website], ["email", "Public contact email", y.email],
    ] },
  ];
  $("company-content").replaceChildren(...sections.map((section) => {
    const details = document.createElement("details"); details.dataset.companyPlatform = section.id;
    const summary = document.createElement("summary"); summary.textContent = section.title;
    const note = document.createElement("p"); note.className = "muted"; note.textContent = section.note;
    const fields = section.fields.map(([id, label, text]) => {
      const wrap = document.createElement("div"); wrap.className = "paste";
      const head = document.createElement("header");
      const title = document.createElement("strong"); title.textContent = label;
      const button = document.createElement("button"); button.type = "button"; button.textContent = "Copy";
      button.dataset.companyCopy = `${section.id}-${id}`;
      button.setAttribute("aria-label", `Copy ${section.title} ${label}`);
      button.addEventListener("click", () => { void copy(text, button); });
      const value = document.createElement("pre"); value.textContent = text;
      head.append(title, button); wrap.append(head, value); return wrap;
    });
    details.append(summary, note, ...fields); return details;
  }));
}

// ---------- state changes ----------

function commitState(next: PanelState, options: { renderForm?: boolean } = {}): void {
  if (!available()) return;
  const archivesAdded = (next.archives?.length ?? 0) > (state.archives?.length ?? 0);
  if (next.pack !== state.pack) { revision += 1; copyPanel?.invalidate(); }
  state = next;
  store.schedule(state);
  render(options);
  if (archivesAdded) setBanner({ tone: "info", title: "Previous client records archived locally.", detail: "The current progress and receipt were reset. Earlier receipts are available under Sprint receipt; Clear All erases archives too." });
}

function setBanner(banner: Banner): void {
  const box = $("banner");
  box.dataset.tone = banner.tone;
  $("banner-title").textContent = banner.title;
  $("banner-detail").textContent = banner.detail ?? "";
}

function setTier(tier: FacebookTier): void {
  const base = starterPack(tier);
  const merged = mergeDefaults(base, state.pack) as FacebookPack;
  merged.tier = tier;
  commitState(editPack(state, merged), { renderForm: true });
}

/** Adds the starter structure under existing values without overwriting any of them. */
function mergeDefaults(base: unknown, value: unknown): unknown {
  if (Array.isArray(value)) return value;
  if (!base || typeof base !== "object" || Array.isArray(base)) return value === undefined ? base : value;
  if (!value || typeof value !== "object") return structuredClone(base);
  const out: Record<string, unknown> = { ...(value as Record<string, unknown>) };
  for (const [key, item] of Object.entries(base as Record<string, unknown>)) out[key] = mergeDefaults(item, out[key]);
  return out;
}

// ---------- chrome plumbing ----------

async function refreshActiveTab(): Promise<chrome.tabs.Tab | null> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  activeTabId = tab?.id ?? null;
  return tab ?? null;
}

type SendResult = { reply: ContentReply; tabId: number } | { error: string; message?: string };

async function send(request: PanelRequest, tabId?: number, allowed: () => boolean = () => true): Promise<SendResult> {
  const tab = await refreshActiveTab();
  if (!allowed()) return { error: "superseded" };
  if (!tab?.id) return { error: "no-tab" };
  if (tabId != null && tab.id !== tabId) return { error: "context", message: "Switch back to the tab you planned." };
  if (!tab.url || !FACEBOOK_TAB.test(tab.url)) return { error: "not-facebook-tab" };
  for (let attempt = 0; ; attempt += 1) {
    try {
      if (!allowed()) return { error: "superseded" };
      const reply = (await chrome.tabs.sendMessage(tab.id, request)) as ContentReply | undefined;
      if (!reply) return { error: "no-receiver" };
      return { reply, tabId: tab.id };
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      if (/Receiving end does not exist|Could not establish connection/i.test(text)) {
        if (request.type === "pagepush:plan" || request.type === "pagepush:status") {
          if (attempt < RETRIES - 1) {
            await wait(RETRY_MS);
            continue;
          }
        }
        return { error: "no-receiver" };
      }
      if (/No tab with id|tab was closed|message port closed|back\/forward cache/i.test(text)) return { error: "disconnected" };
      return { error: "error", message: text };
    }
  }
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function failure(result: SendResult): boolean {
  if ("error" in result) {
    setBanner(bannerFor(result.error, result.message));
    return true;
  }
  if (!result.reply.ok) {
    setBanner(bannerFor(result.reply.code, result.reply.message));
    return true;
  }
  return false;
}

// ---------- actions ----------

async function planView(auto = false): Promise<void> {
  if (busy || !available()) return;
  const check = checkPack(state.pack);
  if (!check.pack) {
    renderPackIssues(check.errors, check.warnings);
    setBanner({ tone: "bad", title: "The pack is not valid yet.", detail: "Fix the pack checks listed above the Plan button, then plan." });
    return;
  }
  const submitted = cleanPack(state.pack);
  const submittedPrint = packFingerprint(submitted);
  const startedRevision = revision, generation = dataGeneration;
  const current = (): boolean => available() && revision === startedRevision && dataGeneration === generation;
  busy = true;
  render();
  try {
    const result = await send({ type: "pagepush:plan", pack: submitted }, undefined, current);
    if (!current() || packFingerprint(state.pack) !== submittedPrint) {
      if (dataGeneration === generation && available()) {
        commitState(invalidate(state, "The pack changed while planning. Plan again."));
        setBanner({ tone: "warn", title: "Pack changed while planning.", detail: "The old reply was discarded. Plan again." });
      }
      return;
    }
    if (failure(result) || "error" in result || !result.reply.ok || !result.reply.plan) {
      // A failed re-plan never leaves an older approval usable.
      commitState(invalidate(state, "This view could not be planned. Plan again."));
      return;
    }
    commitState(startSession(state, result.tabId, result.reply.plan, submittedPrint));
    const plan = result.reply.plan;
    if (plan.errors.length) {
      const refusal = plan.errors.find((item) => ["not-facebook", "page-identity", "not-business-page", "sign-in"].includes(item.code));
      setBanner(refusal ? bannerFor(refusal.code, refusal.message) : { tone: "bad", title: "The plan has errors.", detail: "They are listed in the plan inspector." });
    } else if (!plan.actions.length) {
      setBanner({ tone: "info", title: "Nothing to fill on this view.", detail: "Open the next Page screen; it is planned automatically." });
    } else {
      setBanner({
        tone: "good",
        title: auto ? "Planned the new view." : "Planned.",
        detail: `${plan.actions.filter((a) => a.phase === "draft").length} field(s) to draft, ${plan.actions.filter((a) => a.phase === "commit").length} commit step(s). Review, then Draft.`,
      });
    }
  } finally {
    busy = false;
    render();
  }
}

async function draft(): Promise<void> {
  const session = state.session;
  if (!session || busy || !available() || !draftReadiness(state, { activeTabId }).ok) return;
  const startedRevision = revision, generation = dataGeneration;
  const current = (): boolean => available() && revision === startedRevision && dataGeneration === generation && state.session === session;
  busy = true;
  render();
  try {
    const result = await send({ type: "pagepush:draft", planHash: session.plan.planHash }, session.tabId, current);
    if (!current()) return;
    if (failure(result) || "error" in result || !result.reply.ok || !result.reply.draft) {
      const code = "error" in result ? result.error : result.reply.ok ? "" : result.reply.code;
      if (["context", "disconnected", "no-plan", "confirm"].includes(code)) {
        commitState(invalidate(state, "The tab no longer holds this plan. Plan again."));
      }
      return;
    }
    commitState(recordDraft(state, result.reply.draft));
    const unconfirmed = result.reply.draft.unconfirmed;
    setBanner(unconfirmed.length
      ? { tone: "warn", title: "Drafted, but some fields did not stick.", detail: "Use the copy-paste fallback for them, or fix the pack and plan again." }
      : { tone: "good", title: "Drafted.", detail: "Read every drafted field on the Facebook page, tick the checklist, then Approve & Commit." });
  } finally {
    busy = false;
    render();
  }
}

async function approveAndCommit(approvedAt = new Date()): Promise<void> {
  const session = state.session;
  if (!session || busy || !available() || !commitReadiness(state, { activeTabId }).ok) return;
  const startedRevision = revision, generation = dataGeneration;
  const current = (): boolean => available() && revision === startedRevision && dataGeneration === generation && state.session === session && commitReadiness(state, { activeTabId }).ok;
  busy = true;
  render();
  try {
    const verify = await send({ type: "pagepush:verify", planHash: session.plan.planHash }, session.tabId, current);
    if (!current()) return;
    if (failure(verify) || "error" in verify || !verify.reply.ok) return;
    if (verify.reply.drift?.length) {
      commitState(recordDrift(state, session.plan.planHash, verify.reply.drift));
      setBanner(bannerFor("drift"));
      return;
    }
    const result = await send({ type: "pagepush:commit", planHash: session.plan.planHash }, session.tabId, current);
    if (!current()) return;
    if ("error" in result) {
      commitState(recordCommitRefused(state, { code: "unknown-dispatch", message: "The reply was lost; the action may have been dispatched.", approvedAt }));
      setBanner({ tone: "warn", title: "Action outcome unknown.", detail: "Check Facebook before doing anything else. Do not retry blindly." });
      return;
    }
    if (!result.reply.ok) {
      const uncertain = (result.reply.applied?.length ?? 0) > 0 || ["error", "unconfirmed"].includes(result.reply.code);
      commitState(recordCommitRefused(state, { code: result.reply.code, message: result.reply.message, applied: result.reply.applied, approvedAt }));
      if (uncertain) setBanner({ tone: "warn", title: "Action outcome unverified.", detail: "Some actions may have run. Check Facebook directly; do not retry blindly." });
      else failure(result);
      return;
    }
    commitState(recordCommit(state, new Date(), approvedAt));
    const steps = session.plan.actions.filter((action) => action.phase === "commit").map((action) => action.label);
    setBanner({ tone: "warn", title: `Attempted: ${steps.join(", ")}.`, detail: "Facebook success is unverified. Check the page directly; do not retry blindly." });
  } finally {
    busy = false;
    render();
  }
}

// The personal path presents the plan before any Facebook draft writes. One approval then drafts,
// verifies and attempts the final actions for this exact view, using the existing controller gates.
function personalReadiness(): { ok: boolean; reasons: string[] } {
  const session = state.session;
  if (!session || session.plan.planHash !== personalPlanHash) return { ok: false, reasons: ["Generate and prepare a review for this screen first."] };
  const projected = {
    ...state,
    checklist: { ...state.checklist, reviewedPage: true },
    session: {
      ...session,
      drafted: session.drafted ?? { at: "", applied: session.plan.actions.filter((a) => a.phase === "draft").map((a) => a.id), unconfirmed: [] },
    },
  };
  const readiness = commitReadiness(projected, { activeTabId });
  const reasons = [...readiness.reasons];
  if (session.plan.gates.some((gate) => gate.code === "captcha")) reasons.push("Solve the captcha on Facebook, then plan this view again.");
  if (session.plan.warnings.some((item) => item.code === "ambiguous-save")) reasons.push("Multiple editors have Save buttons. Open one editor at a time, then prepare a new review.");
  return { ok: reasons.length === 0, reasons };
}

function personalStatus(text: string, tone: "info" | "good" | "warn" | "bad" = "info"): void {
  $("personal-status").textContent = text;
  $("personal-status").dataset.tone = tone;
}

async function preparePersonal(): Promise<void> {
  if (!available() || busy) return;
  personalPlanHash = null;
  const startedRevision = revision, generation = dataGeneration, factsRevision = personalFactsRevision;
  const notes = $<HTMLTextAreaElement>("personal-facts").value;
  const pack = structuredClone(state.pack);
  const current = (): boolean => available() && revision === startedRevision && dataGeneration === generation && personalFactsRevision === factsRevision;
  const discarded = (): void => {
    if (available() && dataGeneration === generation) personalStatus("The pack or business facts changed while AI was working. The old result was discarded; generate again.", "warn");
  };
  let generatedPrint: string | null = null;
  busy = true;
  render();
  try {
    const wanted = $<HTMLInputElement>("ollama-model").value.trim() || DEFAULT_OLLAMA_MODEL;
    personalStatus("Checking the local Ollama model…");
    const fetch = window.fetch.bind(window);
    const found = await ollamaStatus(wanted, { fetch });
    if (!current()) { discarded(); return; }
    if (!found.ok) { personalStatus(`${found.message} Start Ollama and try again.`, "warn"); return; }
    // This personal workstation already has a smaller Qwen 3.5 4B model; prefer it to a larger
    // unmatched model when the configured default is absent. The chosen name is shown in status.
    const model = found.match ?? found.models.find((name) => /^qwen3\.5:4b/i.test(name)) ?? found.models[0];
    if (!model) { personalStatus("No Ollama model is installed. Use Check / Load Model below, then try again.", "warn"); return; }
    personalStatus(`Preparing your Page content with ${model}…`);
    const runner = ollamaRunner(model, { fetch });
    const result = await personalDraft(pack, notes, {
      complete: (input) => current() ? runner.complete(input) : Promise.resolve({ ok: false, code: "runtime", message: "Draft superseded." }),
    });
    if (!current()) { discarded(); return; }
    if (!result.ok) { personalStatus(result.message, "warn"); return; }
    const before = state.pack.page.name.trim() ? saveVersion(state) : state;
    commitState(editPack(before, result.pack), { renderForm: true });
    generatedPrint = packFingerprint(result.pack);
    personalDraftWarnings = result.warnings;
    personalStatus(`AI prepared the content. ${result.warnings.join(" ")} Checking the open Facebook screen…`, result.warnings.length ? "warn" : "good");
  } catch {
    if (current()) personalStatus("Could not prepare the AI draft. Your existing pack was not changed.", "bad");
  } finally {
    busy = false;
    render();
  }
  if (!generatedPrint || !available() || generation !== dataGeneration || packFingerprint(state.pack) !== generatedPrint) return;
  await reviewPersonalScreen();
}

async function reviewPersonalScreen(): Promise<void> {
  if (!available() || busy) return;
  personalPlanHash = null;
  const generation = dataGeneration, print = packFingerprint(state.pack);
  const priorSession = state.session;
  await planView();
  if (!available() || generation !== dataGeneration || packFingerprint(state.pack) !== print) return;
  const session = state.session;
  if (!session || session === priorSession || session.stale || session.packPrint !== print) {
    personalStatus("This Facebook screen could not be planned. Open the correct Page screen and try again; the pack is unchanged.", "warn");
    return;
  }
  personalPlanHash = session.plan.planHash;
  personalStatus("Review the content and actions on this screen below. No Facebook form values have been entered by this review.", "good");
  render();
}

async function applyPersonal(): Promise<void> {
  const session = state.session;
  if (!session || busy || !available() || !personalReadiness().ok) return;
  const approvedAt = new Date();
  const startedRevision = revision, generation = dataGeneration;
  let activeSession = session;
  const current = (): boolean => available() && revision === startedRevision && dataGeneration === generation && state.session === activeSession && personalPlanHash === activeSession.plan.planHash;
  let readyToCommit = false;
  busy = true;
  render();
  try {
    if (!activeSession.drafted && activeSession.plan.actions.some((action) => action.phase === "draft")) {
      const result = await send({ type: "pagepush:draft", planHash: activeSession.plan.planHash }, activeSession.tabId, current);
      if (!current()) return;
      if (failure(result) || "error" in result || !result.reply.ok || !result.reply.draft) {
        personalStatus("The approved draft could not be applied. Check Facebook before trying again.", "warn");
        return;
      }
      commitState(recordDraft(state, result.reply.draft));
      activeSession = state.session!;
      if (result.reply.draft.unconfirmed.length) {
        personalStatus("Some fields did not stick. No final action was attempted; check Facebook and prepare a new review.", "warn");
        return;
      }
    }
    if (!current()) return;
    // The approval click is the user's confirmation that they reviewed the displayed output.
    commitState({ ...state, checklist: { ...state.checklist, reviewedPage: true } });
    const ready = commitReadiness(state, { activeTabId });
    if (!ready.ok) { personalStatus(ready.reasons.join(" "), "warn"); return; }
    readyToCommit = true;
  } finally {
    busy = false;
    render();
  }
  if (readyToCommit && current()) {
    await approveAndCommit(approvedAt);
    personalStatus("The approved action was attempted or refused. Check the status above and verify the outcome on Facebook before retrying.", "warn");
  }
}

// ---------- rendering ----------

function render(options: { renderForm?: boolean } = {}): void {
  const offer = tierOffer(state.pack.tier);
  $("offer").textContent = offer ? `$${offer.priceUsd} · ${offer.name.split(": ").pop()}` : "";
  for (const radio of document.querySelectorAll<HTMLInputElement>("input[name='tier']")) radio.checked = radio.value === state.pack.tier;
  if (options.renderForm) renderForm();
  renderTierVisibility();
  renderCounters();
  const check = checkPack(state.pack);
  renderPackIssues(check.errors, check.warnings);
  renderInspector();
  renderChecklist();
  renderProgress();
  renderPaste();
  renderReceipts();
  renderVersions();
  renderPersonal();
  renderControls();
}

function renderVersions(): void {
  const versions = state.versions;
  $("version-status").textContent = versions.length
    ? `${versions.length} saved version${versions.length === 1 ? "" : "s"}, newest first.`
    : "No versions saved yet.";
  $("version-list").replaceChildren(...versions.map((version, index) => {
    const item = document.createElement("li");
    const label = document.createElement("span");
    const date = new Date(version.savedAt).toLocaleString();
    label.textContent = `${date} · ${version.pack.page.name || "Unnamed pack"} · ${version.pack.tier} `;
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "Restore";
    button.setAttribute("aria-label", `Restore ${version.pack.page.name || "unnamed pack"}, saved ${date}`);
    button.addEventListener("click", () => {
      if (!available()) return;
      commitState(restoreVersion(state, index), { renderForm: true });
      setBanner({ tone: "info", title: "Pack version restored.", detail: "Your previous pack was saved in version history; its progress and receipts were archived locally. Plan this view again." });
    });
    item.append(label, button);
    return item;
  }));
}

function renderReceipts(): void {
  const entries = state.receipts ?? [];
  const attempted = entries.filter((entry) => entry.outcome === "attempted" || entry.outcome === "committed").length;
  const other = entries.length - attempted;
  $("receipt-summary").textContent = entries.length
    ? `${entries.length} approval${entries.length === 1 ? "" : "s"}: ${attempted} attempted / unverified${other ? `, ${other} refused or partial` : ""}.`
    : "No approvals for this pack yet.";
  $<HTMLButtonElement>("receipt-download").disabled = entries.length === 0 || !available();
  $<HTMLButtonElement>("receipt-clear").disabled = busy || !available();
  const host = $("receipt-archives");
  host.replaceChildren(...(state.archives ?? []).map((archive, index) => {
    const row = document.createElement("div");
    const label = archive.unverifiedOwner ? "Earlier records - client unknown (may be mixed)" : (archive.pageName || "Unnamed previous pack");
    row.textContent = `${label}: ${archive.receipts.length} approval(s), ${archive.progress.length} progress item(s). `;
    if (archive.progress.length) {
      const details = document.createElement("details");
      const summary = document.createElement("summary"); summary.textContent = "View archived progress";
      const list = document.createElement("ul");
      list.replaceChildren(...archive.progress.map((entry) => plainItem(`${entry.label} - ${entry.status === "drafted" ? "drafted" : "attempted / unverified"} - ${shortUrl(entry.url)}`)));
      details.append(summary, list); row.append(details);
    }
    if (archive.receipts.length) {
      const button = document.createElement("button"); button.type = "button";
      button.textContent = "Download archived receipt"; button.disabled = !available();
      button.setAttribute("aria-label", `Download archived receipt for ${label}`);
      button.addEventListener("click", () => {
        if (!available()) return;
        const selected = state.archives?.[index]; if (selected !== archive) return;
        const pack = starterPack(archive.tier);
        pack.page.name = archive.unverifiedOwner ? "Unattributed earlier records" : archive.pageName;
        const receipt = buildSprintReceipt({ pack, entries: archive.receipts, extensionVersion: manifest.version, unattributed: archive.unverifiedOwner });
        downloadJson(receiptFileName(receipt), receipt);
      });
      row.append(button);
    }
    return row;
  }));
}

/** Saves a JSON file through a data: link, so no downloads permission is needed. */
function downloadJson(fileName: string, value: unknown): void {
  const link = document.createElement("a");
  link.href = `data:application/json;charset=utf-8,${encodeURIComponent(`${JSON.stringify(value, null, 2)}\n`)}`;
  link.download = fileName;
  link.hidden = true;
  document.body.appendChild(link);
  link.click();
  link.remove();
}

function renderForm(): void {
  for (const input of form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>("[data-path]")) {
    const value = readPath(state.pack, input.dataset.path!);
    input.value = typeof value === "string" ? value : "";
  }
}

function renderTierVisibility(): void {
  const allowed = tierFields(state.pack.tier);
  for (const group of form.querySelectorAll<HTMLElement>("fieldset[data-fields]")) {
    group.hidden = !group.dataset.fields!.split(",").some((id) => allowed.has(id));
  }
  $("schedule").hidden = state.pack.hours?.mode !== "Open on selected hours";
}

function renderCounters(): void {
  for (const counter of counters(state.pack)) {
    const el = document.querySelector<HTMLElement>(`[data-counter="${counter.path}"]`);
    if (!el) continue;
    el.textContent = `${counter.used} / ${counter.max}`;
    el.dataset.over = String(counter.over);
  }
}

function renderPackIssues(errors: { message: string }[], warnings: { message: string }[]): void {
  const list = $("pack-issues");
  list.replaceChildren(
    ...errors.map((item) => issueItem("error", item.message)),
    ...warnings.map((item) => issueItem("warning", item.message)),
  );
}

function issueItem(level: "error" | "warning", text: string): HTMLLIElement {
  const li = document.createElement("li");
  li.dataset.level = level;
  li.textContent = text;
  return li;
}

function renderInspector(): void {
  const session = state.session;
  const card = $("inspector");
  card.hidden = !session;
  if (!session) return;
  const plan = session.plan;
  const status = session.committedAt ? "attempted / unverified" : session.stale ? `stale — ${session.stale}` : session.drafted ? "drafted" : "planned";
  $("plan-context").textContent = `${shortUrl(plan.pageUrl)} · ${status}`;
  $("plan-issues").replaceChildren(
    ...plan.errors.map((item) => issueItem("error", item.message)),
    ...plan.warnings.map((item) => issueItem("warning", item.message)),
  );
  $("plan-actions").replaceChildren(...plan.actions.map((action) => {
    const row = document.createElement("tr");
    const value = action.preview.startsWith(`${action.label}: `) ? action.preview.slice(action.label.length + 2) : action.preview;
    const kind = session.drift.includes(action.id)
      ? "drift"
      : session.drafted?.unconfirmed.includes(action.id)
        ? "unconfirmed"
        : session.committedAt
          ? "attempted"
          : session.drafted?.applied.includes(action.id)
            ? "applied"
            : action.phase;
    row.append(cell(action.label), cell(value), badgeCell(kind));
    return row;
  }));
  const gates = plan.gates.map((gate) => gate.message);
  $("plan-gates-wrap").hidden = gates.length === 0;
  $("plan-gates").replaceChildren(...gates.map((text) => issueItem("warning", text)));
  const notes = plan.preview.filter((line) => !plan.actions.some((action) => action.preview === line));
  $("plan-notes-wrap").hidden = notes.length === 0;
  $("plan-notes").replaceChildren(...notes.map((text) => plainItem(text)));
  const deferred = plan.deferred.filter((id) => tierFields(state.pack.tier).has(id));
  $("plan-deferred-wrap").hidden = deferred.length === 0;
  $("plan-deferred").replaceChildren(...deferred.map((id) => {
    const field = fieldById(id);
    return plainItem(`${field.labels[0]} — ${STEP_NAMES[field.step ?? ""] ?? "a later screen"}`);
  }));
  $("plan-hash").textContent = plan.planHash;
}

const STEP_NAMES: Record<string, string> = {
  create: "Page creation form",
  contact: "contact info in Page settings",
  location: "location in Page settings",
  hours: "hours in Page settings",
  cta: "the Add action button dialog",
  post: "the Create post composer",
  customize: "profile and cover photo step",
};

function cell(text: string): HTMLTableCellElement {
  const td = document.createElement("td");
  td.textContent = text;
  return td;
}

function badgeCell(kind: string): HTMLTableCellElement {
  const td = document.createElement("td");
  const badge = document.createElement("span");
  badge.className = "badge";
  badge.dataset.kind = kind;
  badge.textContent = kind === "draft" ? "Draft" : kind === "commit" ? "On approve" : kind === "attempted" ? "Attempted / unverified" : kind[0]!.toUpperCase() + kind.slice(1);
  td.append(badge);
  return td;
}

function plainItem(text: string): HTMLLIElement {
  const li = document.createElement("li");
  li.textContent = text;
  return li;
}

function renderChecklist(): void {
  $<HTMLInputElement>("check-reviewed").checked = state.checklist.reviewedPage;
  $<HTMLInputElement>("check-profile").checked = state.checklist.profilePicture;
  $<HTMLInputElement>("check-cover").checked = state.checklist.coverPhoto;
  $("need-profile").textContent = state.pack.media?.profilePicture === "required" ? "(required)" : "(optional)";
  $("need-cover").textContent = state.pack.media?.coverPhoto === "required" ? "(required)" : "(optional)";
}

function renderProgress(): void {
  $("progress-card").hidden = state.progress.length === 0;
  $("progress").replaceChildren(...state.progress.map((entry) => {
    const row = document.createElement("tr");
    row.append(cell(entry.label), badgeCell(entry.status === "committed" ? "attempted" : entry.status), cell(shortUrl(entry.url)));
    return row;
  }));
}

function renderPaste(): void {
  const blocks = pasteBlocks(state.pack);
  const host = $("paste-blocks");
  if (!blocks.length) {
    host.replaceChildren(plainItem("Fill in the pack to get copy blocks."));
    return;
  }
  host.replaceChildren(...blocks.map((block) => {
    const wrap = document.createElement("div");
    wrap.className = "paste";
    const head = document.createElement("header");
    const title = document.createElement("strong");
    title.textContent = block.label;
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "Copy";
    button.dataset.copy = block.id;
    button.setAttribute("aria-label", `Copy ${block.label}`);
    button.addEventListener("click", () => { void copy(block.text, button); });
    head.append(title, button);
    head.style.display = "flex";
    head.style.justifyContent = "space-between";
    const pre = document.createElement("pre");
    pre.textContent = block.text;
    wrap.append(head, pre);
    return wrap;
  }));
}

function renderControls(): void {
  const context = { activeTabId };
  const canDraft = draftReadiness(state, context);
  const canCommit = commitReadiness(state, context);
  planButton.disabled = busy || !available();
  draftButton.disabled = busy || !available() || !canDraft.ok;
  commitButton.disabled = busy || !available() || !canCommit.ok;
  $<HTMLButtonElement>("personal-prepare").disabled = busy || !available();
  $<HTMLButtonElement>("personal-replan").disabled = busy || !available();
  $<HTMLButtonElement>("personal-file-button").disabled = busy || !available();
  $<HTMLButtonElement>("personal-approve").disabled = busy || !available() || !personalReadiness().ok;
  $<HTMLButtonElement>("company-load-facebook").disabled = busy || !available();
  socialPanel?.render();
  const reasons = state.session ? (state.session.drafted ? canCommit.reasons : canDraft.ok ? canCommit.reasons.filter((r) => !r.startsWith("Tick")) : canDraft.reasons) : [];
  $("reasons").replaceChildren(...reasons.map((reason) => plainItem(reason)));
}

function shortUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.hostname.replace(/^www\./, "")}${parsed.pathname}`;
  } catch {
    return url;
  }
}

async function copy(text: string, button: HTMLButtonElement): Promise<void> {
  let ok = false;
  try {
    await navigator.clipboard.writeText(text);
    ok = true;
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    document.body.append(area);
    area.select();
    ok = (document as Document & { execCommand?: (c: string) => boolean }).execCommand?.("copy") ?? false;
    area.remove();
  }
  button.textContent = ok ? "Copied" : "Select and copy";
  setTimeout(() => { button.textContent = "Copy"; }, 1500);
}

function renderPersonal(): void {
  const session = state.session;
  const show = Boolean(session && personalPlanHash && session.plan.planHash === personalPlanHash);
  $("personal-review").hidden = !show;
  if (!show || !session) return;
  $("personal-target").textContent = `Page: ${state.pack.page.name} · Screen: ${session.url}`;
  const values: [string, string][] = [
    ["Suggested categories", state.pack.page.categories.join(", ")],
    ["Bio", state.pack.page.bio ?? "Not drafted"],
    ["Launch post", state.pack.launchPost?.text ?? "Not drafted"],
  ];
  $("personal-copy").replaceChildren(...values.map(([label, value]) => {
    const block = document.createElement("div");
    const heading = document.createElement("strong"); heading.textContent = label;
    const text = document.createElement("pre"); text.textContent = value;
    block.append(heading, text); return block;
  }));
  const plan = session.plan;
  const actions = plan.actions.map((action) => {
    if (action.phase === "commit") return `On approval: ${action.preview}`;
    const value = typeof action.value === "string" ? action.value
      : Array.isArray(action.value) ? action.value.join(", ") : JSON.stringify(action.value);
    return `Apply after approval: ${action.label}: ${value ?? ""}`;
  });
  $("personal-actions").replaceChildren(...(actions.length ? actions : ["No actions available on this screen."]).map((text) => {
    const item = plainItem(text); item.style.whiteSpace = "pre-wrap"; item.style.overflowWrap = "anywhere"; return item;
  }));
  const extra = plan.preview.filter((line) => !plan.actions.some((action) => action.preview === line));
  $("personal-issues").replaceChildren(
    ...personalDraftWarnings.map((message) => issueItem("warning", message)),
    ...plan.errors.map((item) => issueItem("error", item.message)),
    ...plan.warnings.map((item) => issueItem("warning", item.message)),
    ...plan.gates.map((gate) => issueItem("warning", gate.message)),
    ...extra.map((line) => issueItem("warning", line)),
    ...plan.deferred.filter((id) => tierFields(state.pack.tier).has(id)).map((id) => issueItem("warning", `${fieldById(id).labels[0]} is on another screen.`)),
  );
  $("personal-reasons").replaceChildren(...personalReadiness().reasons.map(plainItem));
}

// ---------- events ----------

form.addEventListener("input", (event) => {
  const target = event.target as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
  const path = target.dataset?.path;
  if (!path) return;
  const pack = structuredClone(state.pack);
  setPath(pack, path, target.value);
  commitState(editPack(state, pack));
});
form.addEventListener("change", (event) => {
  const target = event.target as HTMLSelectElement;
  if (target.tagName !== "SELECT" || !target.dataset.path) return;
  const pack = structuredClone(state.pack);
  setPath(pack, target.dataset.path, target.value);
  commitState(editPack(state, pack));
});
form.addEventListener("submit", (event) => event.preventDefault());

for (const radio of document.querySelectorAll<HTMLInputElement>("input[name='tier']")) {
  radio.addEventListener("change", () => { if (radio.checked) setTier(radio.value as FacebookTier); });
}

$<HTMLTextAreaElement>("personal-facts").addEventListener("input", () => {
  personalFactsRevision += 1;
  if (personalPlanHash) { personalPlanHash = null; personalStatus("Facts changed. Generate a new review before approving.", "info"); render(); }
});
$("personal-file-button").addEventListener("click", () => {
  if (available() && !busy) $<HTMLInputElement>("personal-file").click();
});
$<HTMLInputElement>("personal-file").addEventListener("change", async () => {
  if (!available() || busy) return;
  const input = $<HTMLInputElement>("personal-file");
  const file = input.files?.[0]; input.value = "";
  if (!file) return;
  const token = ++personalFactsRevision, generation = dataGeneration;
  try {
    const result = await readBriefFile(file);
    if (!available() || generation !== dataGeneration || token !== personalFactsRevision) return;
    if (!result.ok) { personalStatus(result.message, "warn"); return; }
    $<HTMLTextAreaElement>("personal-facts").value = result.text;
    personalPlanHash = null;
    render();
    personalStatus("Document read locally. Review the facts, then generate the AI draft.", "good");
  } catch {
    if (available() && generation === dataGeneration && token === personalFactsRevision) personalStatus("Could not read that document. Try a text file instead.", "warn");
  }
});
$("personal-prepare").addEventListener("click", () => { void preparePersonal(); });
$("personal-replan").addEventListener("click", () => { void reviewPersonalScreen(); });
$("personal-approve").addEventListener("click", () => { void applyPersonal(); });

$("company-load-facebook").addEventListener("click", () => {
  if (!available() || busy) return;
  const result = mergeCompanyFacebook(state.pack);
  if (!result.ok) {
    $("company-status").textContent = result.message;
    return;
  }
  if (!result.added.length) {
    $("company-status").textContent = "The existing pack already has these fields. Nothing was changed.";
    return;
  }
  const before = saveVersion(state);
  personalPlanHash = null;
  personalDraftWarnings = [];
  commitState(editPack(before, result.pack), { renderForm: true });
  $("company-status").textContent = `Added ${result.added.join(", ")}. Existing values were preserved and the prior pack was saved in Version History. Review the suggested category and prepare a Facebook screen before approval.`;
});

$("starter").addEventListener("click", () => {
  if (!available()) return;
  const button = $<HTMLButtonElement>("starter");
  if (button.dataset.armed !== "true" && cleanPack(state.pack).page.name) {
    button.dataset.armed = "true";
    button.textContent = "Click again to replace the pack";
    setTimeout(() => { button.dataset.armed = ""; button.textContent = "Start a blank pack"; }, 4000);
    return;
  }
  button.dataset.armed = "";
  button.textContent = "Start a blank pack";
  commitState(replacePack(state, starterPack(state.pack.tier)), { renderForm: true });
  setBanner({ tone: "info", title: `Blank ${state.pack.tier} pack ready.`, detail: "Previous progress and receipts were archived locally. Fill in the client details, then plan." });
});

$("import").addEventListener("click", () => $<HTMLInputElement>("import-file").click());
$<HTMLInputElement>("import-file").addEventListener("change", async () => {
  if (!available()) return;
  const startedRevision = revision, generation = dataGeneration;
  const input = $<HTMLInputElement>("import-file");
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(await file.text());
  } catch (error) {
    if (!available() || revision !== startedRevision || dataGeneration !== generation) return;
    setBanner({ tone: "bad", title: "That file is not valid JSON.", detail: (error as Error).message });
    return;
  }
  if (!available() || revision !== startedRevision || dataGeneration !== generation) return;
  importPack(parsed);
});

/** Exposed for tests through the same path a file import takes. */
function importPack(parsed: unknown): void {
  const check = checkPack(parsed);
  const shapeErrors = check.errors.filter((item) => item.code === "shape" || item.code === "type" || item.code === "tier" || item.code === "enum");
  if (!check.pack || shapeErrors.length) {
    renderPackIssues(check.errors, check.warnings);
    setBanner({ tone: "bad", title: "Import refused.", detail: "The file does not match the Page Push Facebook pack format. Nothing was changed." });
    return;
  }
  const merged = mergeDefaults(starterPack(check.pack.tier), parsed) as FacebookPack;
  commitState(replacePack(state, merged), { renderForm: true });
  setBanner({ tone: "info", title: "Pack imported; previous records archived locally.", detail: check.errors.length ? "It still has errors; they are listed above the Plan button." : "Open the Facebook view and plan it." });
}

$("export").addEventListener("click", () => {
  const pack = cleanPack(state.pack);
  const blob = new Blob([`${JSON.stringify(pack, null, 2)}\n`], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  const slug = (pack.page.name || "pack").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "pack";
  link.href = url;
  link.download = `pagepush-${slug}-${pack.tier}.json`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

$("version-save").addEventListener("click", () => {
  const next = saveVersion(state);
  if (next === state) {
    setBanner({ tone: "info", title: "This version is already saved.", detail: "Edit the pack before saving another version." });
    return;
  }
  commitState(next);
  setBanner({ tone: "good", title: "Pack version saved locally.", detail: "It stays in this browser until cleared or replaced by the 20-version limit." });
});

planButton.addEventListener("click", () => { void planView(); });
draftButton.addEventListener("click", () => { void draft(); });
commitButton.addEventListener("click", () => { void approveAndCommit(); });
$("receipt-download").addEventListener("click", () => {
  if (!available() || !(state.receipts ?? []).length) return;
  const receipt = buildSprintReceipt({ pack: state.pack, entries: state.receipts, extensionVersion: manifest.version });
  downloadJson(receiptFileName(receipt), receipt);
  setBanner({ tone: "good", title: "Sprint receipt downloaded.", detail: `${receipt.totals.approvals} approval(s), SHA-256 ${receipt.sha256.slice(0, 12)}…` });
});

for (const [id, key] of [["check-reviewed", "reviewedPage"], ["check-profile", "profilePicture"], ["check-cover", "coverPhoto"]] as const) {
  $<HTMLInputElement>(id).addEventListener("change", (event) => {
    commitState({ ...state, checklist: { ...state.checklist, [key]: (event.target as HTMLInputElement).checked } });
  });
}

$("clear").addEventListener("click", async () => {
  const button = $<HTMLButtonElement>("clear");
  if (button.dataset.armed !== "true") {
    button.dataset.armed = "true";
    button.textContent = "Click again to erase all Page Push data";
    setTimeout(() => { button.dataset.armed = ""; button.textContent = "Clear All Local Data"; }, 5000);
    return;
  }
  if (clearing) return;
  button.dataset.armed = "";
  button.textContent = "Clearing..."; button.disabled = true;
  clearing = true; dataGeneration += 1; revision += 1; copyPanel?.invalidate(); socialPanel?.invalidate();
  try {
    await store.clear();
    state = initialState();
    personalPlanHash = null; personalFactsRevision += 1; personalDraftWarnings = [];
    $<HTMLTextAreaElement>("personal-facts").value = "";
    personalStatus("Uses an installed local Ollama model. Configure it in the AI drafting card below.");
    $<HTMLInputElement>("ollama-model").value = "";
    clearing = false; starting = false;
    render({ renderForm: true });
    setBanner({ tone: "warn", title: "Local data cleared in this panel.", detail: "Another panel or an already-started write can restore data. Close other panels, recheck and clear again if needed. Downloaded files and Facebook data are not erased. A Facebook action already dispatched may still finish; check Facebook directly." });
  } catch {
    clearing = false; starting = false;
    render({ renderForm: true });
    setBanner({ tone: "bad", title: "Could not clear local data.", detail: "Try Clear All again. Some data may remain." });
  } finally { button.disabled = false; button.textContent = "Clear All Local Data"; }
});

chrome.tabs.onActivated.addListener(() => { void refreshActiveTab().then(() => render()); });
chrome.tabs.onRemoved.addListener((tabId) => {
  if (state.session?.tabId !== tabId) return;
  commitState(invalidate(state, "The Facebook tab was closed."));
  setBanner(bannerFor("disconnected"));
});
chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
  if (state.session?.tabId !== tabId) return;
  if (change.url && change.url !== state.session.url) {
    commitState(invalidate(state, "The page navigated since this plan."));
    setBanner({ tone: "info", title: "Facebook moved to a new view.", detail: "Planning it again; the earlier approval no longer applies." });
  }
  if (change.status === "complete" && tab.url && tab.url !== state.session?.url && tab.active) void planView(true);
});

chrome.runtime.onMessage.addListener((message: unknown, sender) => {
  if (!available() || !isContentEvent(message)) return undefined;
  if (sender.tab?.id == null || sender.tab.id !== state.session?.tabId) return undefined;
  onContentEvent(message);
  return undefined;
});

function onContentEvent(event: ContentEvent): void {
  const session = state.session;
  if (!session) return;
  if (event.type === "pagepush:drift") {
    commitState(recordDrift(state, event.planHash, event.fields));
    setBanner(bannerFor("drift", `Changed after drafting: ${event.fields.map((id) => fieldById(id).labels[0]).join(", ")}. Plan again to approve the page as it is now.`));
    return;
  }
  if (event.reason === "navigated") {
    commitState(invalidate(state, "The page navigated since this plan."));
    void planView(true);
    return;
  }
  if (!session.drafted && !session.committedAt) {
    void planView(true);
    return;
  }
  setBanner({ tone: "info", title: "A Facebook dialog opened or closed.", detail: "If it has fields from the pack, plan again to include them. Your current draft still stands." });
}

// Optional copy drafting (offline facts, or a local Ollama on a click). Drafts edit the pack, and a
// pack edit blocks Draft and Commit until the view is planned again, so drafted copy reaches
// Facebook only through a fresh Plan -> Draft -> Approve & Commit.
copyPanel = wireCopyPanel({
  doc: document,
  fetch: window.fetch.bind(window),
  storage: { get: (key) => chrome.storage.local.get(key), set: (items) => store.write(items), clear: () => store.clear() },
  pack: () => state.pack,
  revision: () => revision,
  available,
  applyCopy(copy) {
    const pack = structuredClone(state.pack);
    if (copy.bio != null) setPath(pack, "page.bio", copy.bio);
    if (copy.launchPost != null) setPath(pack, "launchPost.text", copy.launchPost);
    commitState(editPack(state, pack), { renderForm: true });
  },
  setBanner,
});

// ---------- start ----------

async function start(): Promise<void> {
  buildStaticControls();
  socialPanel = wireSocialPanel(document, () => available() && !busy);
  const generation = dataGeneration;
  const saved = await load(chrome.storage.local);
  if (generation !== dataGeneration) return;
  if (saved) {
    state = { pack: saved.pack, checklist: saved.checklist, progress: saved.progress ?? [], session: saved.session, receipts: saved.receipts ?? [], versions: readVersions(saved.versions), archives: saved.archives ?? [] };
    if (!saved.recordsScoped) {
      const previous = state;
      state = archiveRecords(state, true);
      if (state !== previous) store.schedule(state);
    }
  }
  starting = false;
  await refreshActiveTab();
  if (generation !== dataGeneration) return;
  render({ renderForm: true });
  const session = state.session;
  if (!session || session.committedAt || session.stale) return;
  const startedRevision = revision;
  const current = (): boolean => available() && generation === dataGeneration && revision === startedRevision && state.session === session;
  const status = await send({ type: "pagepush:status" }, session.tabId, current);
  if (!current()) return;
  const holds = !("error" in status) && status.reply.ok && status.reply.plan?.planHash === session.plan.planHash;
  if (!holds) {
    commitState(invalidate(state, "The tab no longer holds this plan (it reloaded or navigated). Plan again."));
    return;
  }
  if (!("error" in status) && status.reply.ok && status.reply.drift?.length) {
    commitState(recordDrift(state, session.plan.planHash, status.reply.drift));
  }
  setBanner({ tone: "info", title: "Resumed the last plan.", detail: "The Facebook tab still holds it." });
}

void start();
