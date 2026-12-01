import type { FillPlan } from "../types.ts";
import { isSocialScreen, type SocialScreen } from "./social-fields.ts";
import type { SocialReply, SocialRequest } from "./social-controller.ts";

interface Review { tabId: number; url: string; screen: SocialScreen; plan: FillPlan; previous: Record<string, string> }

/** Ephemeral, per-screen review. It never stores a platform page or approval in extension storage. */
export function wireSocialPanel(doc: Document, available: () => boolean, tabs: typeof chrome.tabs = chrome.tabs): { invalidate(): void; render(): void } {
  const el = <T extends HTMLElement>(id: string): T => {
    const found = doc.getElementById(id);
    if (!found) throw new Error(`Missing #${id}`);
    return found as T;
  };
  const screen = el<HTMLSelectElement>("social-screen");
  const reviewButton = el<HTMLButtonElement>("social-review-button");
  const applyButton = el<HTMLButtonElement>("social-apply-button");
  const consent = el<HTMLInputElement>("social-confirm");
  const status = el("social-screen-status");
  const container = el("social-screen-review");
  let review: Review | null = null;
  let working = false;
  let generation = 0;

  function render(): void {
    const ready = available() && !working;
    reviewButton.disabled = !ready;
    screen.disabled = !ready;
    applyButton.disabled = !ready || !review || !consent.checked || review.plan.errors.length > 0 || review.plan.gates.length > 0 || !review.plan.actions.length;
    container.hidden = !review;
  }
  function invalidate(): void {
    generation += 1; review = null; consent.checked = false;
    render();
  }
  function line(text: string): HTMLLIElement {
    const item = doc.createElement("li"); item.textContent = text; item.style.whiteSpace = "pre-wrap"; item.style.overflowWrap = "anywhere"; return item;
  }
  function show(next: Review): void {
    el("social-target").textContent = `${next.screen} · ${next.url}`;
    el("social-fields").replaceChildren(...next.plan.actions.map((action) => {
      if (action.phase === "commit") return line(`Final action after filling: ${action.label}`);
      const value = typeof action.value === "string" ? action.value : JSON.stringify(action.value);
      return line(`${action.label}\nCurrently: ${next.previous[action.id] || "(empty)"}\nAfter approval: ${value}`);
    }));
    const notes = [
      ...next.plan.errors.map((issue) => `Blocked: ${issue.message}`),
      ...next.plan.warnings.map((issue) => `Warning: ${issue.message}`),
      ...next.plan.gates.map((gate) => `Blocked: ${gate.message}`),
      ...next.plan.preview.filter((item) => !next.plan.actions.some((action) => action.preview === item)),
      ...next.plan.deferred.map((id) => `${id}: not recognized on this screen; open its editor or complete it manually.`),
    ];
    el("social-notes").replaceChildren(...notes.map(line));
  }
  async function plan(): Promise<void> {
    if (!available() || working || !isSocialScreen(screen.value)) return;
    invalidate();
    const token = generation, selected = screen.value;
    working = true; render(); status.textContent = "Checking the current screen. No form values are being entered.";
    try {
      const [tab] = await tabs.query({ active: true, currentWindow: true });
      if (token !== generation) return;
      if (!tab?.id || !tab.url) { status.textContent = "Open the intended social account form in the active tab."; return; }
      const reply = await tabs.sendMessage(tab.id, { type: "pagepush-social:plan", screen: selected } satisfies SocialRequest) as SocialReply | undefined;
      if (token !== generation) return;
      if (!reply?.ok || !reply.plan || reply.url !== tab.url) {
        status.textContent = reply && !reply.ok ? reply.message : "Could not review this tab. Open the matching form and reload it after updating Page Push."; return;
      }
      review = { tabId: tab.id, url: reply.url, screen: selected, plan: reply.plan, previous: reply.previous ?? {} };
      show(review);
      status.textContent = reply.plan.errors.length || reply.plan.gates.length ? "Review is blocked. Resolve the issues shown and plan again." : reply.plan.actions.length ? "Review the full proposed changes and confirm the account before approving." : "No supported fields were recognized on this screen. Use the copy controls or open another editor.";
    } catch {
      if (token === generation) status.textContent = "Page Push could not reach this form. Open the matching LinkedIn or YouTube Studio screen and reload it after updating the extension.";
    } finally { working = false; render(); }
  }
  async function apply(): Promise<void> {
    const selected = review;
    if (!selected || !available() || working || !consent.checked || selected.plan.errors.length || selected.plan.gates.length || !selected.plan.actions.length) return;
    const token = generation;
    working = true; render();
    try {
      const [tab] = await tabs.query({ active: true, currentWindow: true });
      if (token !== generation) return;
      if (tab?.id !== selected.tabId || tab.url !== selected.url) { status.textContent = "The active tab changed. Plan the intended account screen again."; return; }
      // Consume the panel-side approval before dispatch. A lost reply must never cause an automatic retry.
      review = null; consent.checked = false;
      const reply = await tabs.sendMessage(selected.tabId, { type: "pagepush-social:apply", planHash: selected.plan.planHash } satisfies SocialRequest) as SocialReply | undefined;
      if (token !== generation) return;
      if (!reply || !reply.ok) {
        status.textContent = reply && !reply.ok ? `${reply.message} Check the platform before retrying.` : "The reply was lost. Some fields may have changed; inspect the platform before retrying.";
      } else if (reply.unconfirmed?.length) {
        status.textContent = `Some fields did not stick (${reply.unconfirmed.join(", ")}). Inspect the platform before retrying. No Save or Post was clicked.`;
      } else if (reply.finalAttempted) {
        status.textContent = `Filled ${reply.applied?.length ?? 0} field(s) and attempted ${reply.finalAttempted}. The platform has not confirmed success; verify it before retrying.`;
      } else {
        status.textContent = `Filled ${reply.applied?.length ?? 0} field(s). No Save or Post was clicked. Review on the platform and use its final control yourself.`;
      }
    } catch {
      if (token === generation) status.textContent = "The result is unknown. Some fields may have changed; inspect the platform before retrying.";
    } finally { working = false; render(); }
  }
  screen.addEventListener("change", () => { invalidate(); status.textContent = "Choose the matching open form, then prepare a review."; });
  consent.addEventListener("change", render);
  reviewButton.addEventListener("click", () => { void plan(); });
  applyButton.addEventListener("click", () => { void apply(); });
  tabs.onActivated.addListener(() => invalidate());
  tabs.onRemoved.addListener((tabId) => { if (review?.tabId === tabId) invalidate(); });
  tabs.onUpdated.addListener((tabId, change) => { if (review?.tabId === tabId && (change.url || change.status === "loading")) invalidate(); });
  render();
  return { invalidate, render };
}
