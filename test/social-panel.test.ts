import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Window } from "happy-dom";
import { companyContent } from "../src/extension/company-content.ts";
import { createSocialController, type SocialRequest } from "../src/extension/social-controller.ts";
import { wireSocialPanel } from "../src/extension/social-panel.ts";

const URL = "https://www.linkedin.com/company/example/admin/edit/";
async function harness(lostReply = false) {
  const siteWindow = new Window({ url: URL });
  const page = siteWindow.document as unknown as Document;
  page.body.innerHTML = '<h1>Hammurabi Coding Company LLC</h1><form><label for="tag">Tagline</label><input id="tag" value="Old"><button id="save" type="button">Save</button></form>';
  let saves = 0, applied = 0;
  page.getElementById("save")!.addEventListener("click", () => { saves += 1; });
  const controller = createSocialController({ document: page, location: { href: URL }, settleMs: 5 });
  const panelWindow = new Window({ url: "chrome-extension://pagepush/sidepanel.html" });
  panelWindow.document.write(readFileSync("src/extension/sidepanel.html", "utf8"));
  const panel = panelWindow.document as unknown as Document;
  let current = { id: 7, url: URL };
  const activated: (() => void)[] = [];
  const tabs = {
    query: async () => [current],
    sendMessage: async (_id: number, request: SocialRequest) => {
      if (request.type === "pagepush-social:apply") applied += 1;
      const result = await controller.handle(request);
      if (lostReply && request.type === "pagepush-social:apply") throw new Error("Simulated lost reply");
      return structuredClone(result);
    },
    onActivated: { addListener: (listener: () => void) => activated.push(listener) },
    onRemoved: { addListener: () => undefined },
    onUpdated: { addListener: () => undefined },
  } as unknown as typeof chrome.tabs;
  wireSocialPanel(panel, () => true, tabs);
  const select = panel.getElementById("social-screen") as HTMLSelectElement;
  select.value = "linkedin-edit";
  select.dispatchEvent(new panelWindow.Event("change") as unknown as Event);
  async function tick() { for (let i = 0; i < 30; i += 1) await new Promise((resolve) => setTimeout(resolve, 1)); }
  return { panel, panelWindow, page, tick, get saves() { return saves; }, get applied() { return applied; }, switchTab() { current = { id: 8, url: URL }; for (const fn of activated) fn(); } };
}

test("social panel shows full current and proposed text and requires explicit confirmation", async () => {
  const h = await harness();
  const review = h.panel.getElementById("social-review-button") as HTMLButtonElement;
  const apply = h.panel.getElementById("social-apply-button") as HTMLButtonElement;
  review.click(); await h.tick();
  assert.equal((h.page.getElementById("tag") as HTMLInputElement).value, "Old");
  assert.match(h.panel.getElementById("social-fields")!.textContent!, /Currently: Old/);
  assert.ok(h.panel.getElementById("social-fields")!.textContent!.includes(companyContent.linkedin.tagline));
  assert.match(h.panel.getElementById("social-fields")!.textContent!, /Final action after filling: Save/);
  assert.equal(apply.disabled, true);
  apply.click(); await h.tick();
  assert.equal(h.applied, 0);
  const confirm = h.panel.getElementById("social-confirm") as HTMLInputElement;
  confirm.checked = true; confirm.dispatchEvent(new h.panelWindow.Event("change") as unknown as Event);
  assert.equal(apply.disabled, false);
  apply.click(); await h.tick();
  assert.equal(h.applied, 1);
  assert.equal(h.saves, 1);
  assert.equal((h.page.getElementById("tag") as HTMLInputElement).value, companyContent.linkedin.tagline);
  assert.match(h.panel.getElementById("social-screen-status")!.textContent!, /attempted Save.*not confirmed/);
  apply.click(); await h.tick();
  assert.equal(h.saves, 1);
});

test("switching tabs invalidates the displayed approval", async () => {
  const h = await harness();
  (h.panel.getElementById("social-review-button") as HTMLButtonElement).click(); await h.tick();
  const confirm = h.panel.getElementById("social-confirm") as HTMLInputElement;
  confirm.checked = true; confirm.dispatchEvent(new h.panelWindow.Event("change") as unknown as Event);
  h.switchTab();
  assert.equal((h.panel.getElementById("social-apply-button") as HTMLButtonElement).disabled, true);
  assert.equal(h.panel.getElementById("social-screen-review")!.hidden, true);
  assert.equal(h.applied, 0);
  assert.equal(h.saves, 0);
});

test("a lost reply leaves the outcome uncertain and cannot replay the approval", async () => {
  const h = await harness(true);
  (h.panel.getElementById("social-review-button") as HTMLButtonElement).click(); await h.tick();
  const confirm = h.panel.getElementById("social-confirm") as HTMLInputElement;
  confirm.checked = true; confirm.dispatchEvent(new h.panelWindow.Event("change") as unknown as Event);
  const apply = h.panel.getElementById("social-apply-button") as HTMLButtonElement;
  apply.click(); await h.tick();
  assert.equal(h.applied, 1);
  assert.equal(h.saves, 1);
  assert.match(h.panel.getElementById("social-screen-status")!.textContent!, /result is unknown.*inspect the platform/i);
  assert.equal(apply.disabled, true);
  apply.click(); await h.tick();
  assert.equal(h.applied, 1);
  assert.equal(h.saves, 1);
});
