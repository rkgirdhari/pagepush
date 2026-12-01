// Business hours staging against synthetic editors. Facebook's real hours editor has not been
// captured (it is locked until a Page has an address), so these fixtures model the shapes Page
// Push recognises, and one it must refuse. All names are fictional.
import assert from "node:assert/strict";
import { test } from "node:test";
import { approve, executeCommit, executeDraft, planFacebook } from "../src/index.ts";
import type { FacebookPack } from "../src/index.ts";
import { normalizeSlot } from "../src/hours.ts";
import { load } from "./helpers.ts";
import { countClicks, PAGE_URL } from "./facebook-helpers.ts";

const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

type Variant = "select" | "time" | "combobox" | "unknown";

const pack: FacebookPack = {
  tier: "standard",
  page: { name: "Northline Studio", categories: ["Software Company"] },
  hours: {
    mode: "Open on selected hours",
    schedule: { monday: "9am-5pm", tuesday: "9am-5pm", wednesday: "9am-5pm", thursday: "9am-5pm", friday: "9am-5pm", saturday: "10:00-14:00", sunday: "Closed" },
  },
  media: { profilePicture: "optional", coverPhoto: "optional" },
};

function timeOptions(): string {
  const items: string[] = [];
  for (let minutes = 0; minutes < 24 * 60; minutes += 30) {
    const hour = Math.floor(minutes / 60), minute = minutes % 60;
    const label = `${hour % 12 === 0 ? 12 : hour % 12}:${String(minute).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`;
    items.push(`<option value="${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}">${label}</option>`);
  }
  return items.join("");
}

function timeControls(variant: Variant, day: string): string {
  if (variant === "select") {
    return `<select aria-label="Opening time"><option value="">--</option>${timeOptions()}</select><select aria-label="Closing time"><option value="">--</option>${timeOptions()}</select>`;
  }
  if (variant === "time") return `<input type="time" aria-label="Opens"><input type="time" aria-label="Closes">`;
  if (variant === "combobox") {
    return ["Opening time", "Closing time"].map((label, index) =>
      `<span><input role="combobox" aria-label="${label}" aria-controls="${day}-${index}-list"><ul role="listbox" id="${day}-${index}-list"></ul></span>`).join("");
  }
  return `<span class="slot">9:00 AM</span><span class="slot">5:00 PM</span>`;
}

/**
 * A Page view with an hours editor. Choosing "Open on selected hours" renders the day rows a moment
 * later; switching a day on renders its time controls a moment after that, like React would.
 */
function hoursDoc(variant: Variant): Document {
  const doc = load(`
    <div role="main">
      <h1>Northline Studio</h1>
      <a role="link" href="#">Professional dashboard</a>
      <section aria-label="Hours editor">
        <div role="radiogroup" aria-label="Hours">
          <label><input type="radio" name="hours"> No hours available</label>
          <label><input type="radio" name="hours"> Always open</label>
          <label><input type="radio" name="hours" id="mode-selected"> Open on selected hours</label>
        </div>
        <div id="days"></div>
        <div role="button" tabindex="0" id="fb-hours-save" aria-label="Save">Save</div>
      </section>
    </div>`);
  const view = doc.defaultView!;
  doc.getElementById("mode-selected")!.addEventListener("change", () => {
    view.setTimeout(() => {
      doc.getElementById("days")!.innerHTML = DAYS.map((day) => variant === "unknown"
        ? `<div role="group" aria-label="${day}">${timeControls(variant, day)}</div>`
        : `<div role="group" aria-label="${day}"><div role="switch" aria-checked="false" aria-label="Open on ${day}"></div><span class="times"></span></div>`).join("");
      for (const row of doc.querySelectorAll("#days [role='group']")) {
        const toggle = row.querySelector("[role='switch']");
        toggle?.addEventListener("click", () => {
          const on = toggle.getAttribute("aria-checked") !== "true";
          toggle.setAttribute("aria-checked", String(on));
          view.setTimeout(() => {
            const slot = row.querySelector(".times")!;
            slot.innerHTML = on ? timeControls(variant, row.getAttribute("aria-label")!) : "";
            if (variant === "combobox") wireTypeahead(doc, slot);
          }, 20);
        });
      }
    }, 30);
  });
  return doc;
}

/** Typing into a time box lists matching times a moment later; clicking one fills the box. */
function wireTypeahead(doc: Document, root: Element): void {
  const view = doc.defaultView!;
  for (const input of root.querySelectorAll<HTMLInputElement>("input[role='combobox']")) {
    const list = doc.getElementById(input.getAttribute("aria-controls")!)!;
    input.addEventListener("input", () => {
      const typed = input.value;
      view.setTimeout(() => {
        list.innerHTML = `<li role="option">${typed}</li>`;
        list.querySelector("li")!.addEventListener("click", () => { input.value = typed; list.innerHTML = ""; });
      }, 15);
    });
  }
}

function selected(doc: Document, day: string): string[] {
  const row = doc.querySelector(`[role='group'][aria-label='${day}']`)!;
  const toggle = row.querySelector("[role='switch']")?.getAttribute("aria-checked");
  const times = Array.from(row.querySelectorAll("select, input")).map((el) => (el as HTMLInputElement).value);
  return [toggle ?? "", ...times];
}

for (const variant of ["select", "time", "combobox"] as const) {
  test(`hours (${variant}): selecting the mode reveals the days, a re-plan stages every day, and Save waits`, async () => {
    const doc = hoursDoc(variant);
    const clicks = countClicks(doc, ["fb-hours-save"]);

    // First pass: the days are not rendered yet, so only the mode is staged.
    const first = planFacebook(doc, pack, PAGE_URL);
    assert.deepEqual(first.errors, []);
    assert.ok(first.actions.some((action) => action.id === "hoursMode"));
    assert.ok(first.deferred.includes("hoursSchedule"));
    assert.ok(first.preview.some((line) => line.startsWith("Opening times: set by hand")), "copy-paste fallback until staged");
    assert.deepEqual((await executeDraft(doc, first, { settleMs: 800 })).unconfirmed, []);
    await new Promise((resolve) => setTimeout(resolve, 60));

    // Second pass (what auto-stage does when the view changes): every day is staged.
    const second = planFacebook(doc, pack, PAGE_URL);
    const hours = second.actions.find((action) => action.id === "hoursSchedule");
    assert.ok(hours, JSON.stringify(second.warnings));
    assert.match(hours!.preview, /mon 09:00-17:00.*sat 10:00-14:00, sun Closed/);
    assert.equal(second.preview.some((line) => line.startsWith("Opening times: set by hand")), false);
    const draft = await executeDraft(doc, second, { settleMs: 800 });
    assert.deepEqual(draft.unconfirmed, []);

    assert.deepEqual(selected(doc, "Monday"), ["true", "09:00", "17:00"].map((value, index) => (index && variant === "combobox" ? (value === "09:00" ? "9:00 AM" : "5:00 PM") : value)));
    assert.equal(selected(doc, "Saturday")[0], "true");
    assert.deepEqual(selected(doc, "Sunday"), ["false"], "Sunday stays switched off (closed)");
    assert.equal(clicks["fb-hours-save"], 0, "staging never clicks Save");

    await executeCommit(doc, second, approve(second), { settleMs: 500 });
    assert.equal(clicks["fb-hours-save"], 1);
  });
}

test("an hours editor Page Push does not recognise falls back to the copy-paste note", async () => {
  const doc = hoursDoc("unknown");
  const first = planFacebook(doc, pack, PAGE_URL);
  await executeDraft(doc, first, { settleMs: 500 });
  await new Promise((resolve) => setTimeout(resolve, 60));
  const plan = planFacebook(doc, pack, PAGE_URL);
  assert.equal(plan.actions.some((action) => action.id === "hoursSchedule"), false);
  assert.ok(plan.preview.some((line) => line.startsWith("Opening times: set by hand")));
});

test("a schedule that is not a time range is a plan error, not a guess", async () => {
  const doc = hoursDoc("time");
  const first = planFacebook(doc, pack, PAGE_URL);
  await executeDraft(doc, first, { settleMs: 500 });
  await new Promise((resolve) => setTimeout(resolve, 60));
  const bad = planFacebook(doc, { ...pack, hours: { mode: "Open on selected hours", schedule: { monday: "mornings" } } }, PAGE_URL);
  assert.ok(bad.errors.some((item) => item.fieldId === "hoursSchedule" && item.code === "hours-format"));
  assert.equal(normalizeSlot("9:00–17:00"), "09:00-17:00");
  assert.equal(normalizeSlot("closed"), "Closed");
});
