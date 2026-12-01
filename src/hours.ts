// Business hours: time parsing and recognition of a weekly hours editor.
//
// Facebook's hours editor was not captured live (it stays locked until a Page has an address), so
// recognition is strict and fails closed. A day row is an element named by a weekday (aria-label,
// legend, or leading text) that holds either two time controls (input[type=time], a <select> of
// times, or a combobox/text input labelled as an opening or closing time) or an open/closed switch
// that reveals them. If any configured day does not match, nothing is staged and the person gets
// the copy-paste hours note instead.
import type { Weekday } from "./shims/facebook.ts";

export const WEEK: Weekday[] = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];

// ---------- times ----------

/** "9", "9am", "9:30 pm", "17:00", "noon", "midnight" → minutes after midnight, or null. */
export function minutesOf(token: string, meridiemHint?: "am" | "pm"): number | null {
  const text = token.trim().toLowerCase().replace(/\./g, "");
  if (text === "noon") return 12 * 60;
  if (text === "midnight") return 24 * 60;
  const match = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm|a|p)?$/.exec(text);
  if (!match) return null;
  let hour = Number(match[1]);
  const minute = Number(match[2] ?? 0);
  const meridiem = (match[3]?.[0] === "a" ? "am" : match[3]?.[0] === "p" ? "pm" : undefined) ?? meridiemHint;
  if (minute > 59 || hour > 24) return null;
  if (meridiem === "pm" && hour < 12) hour += 12;
  if (meridiem === "am" && hour === 12) hour = 0;
  return hour * 60 + minute;
}

export function hhmm(total: number): string {
  const clamped = Math.min(total, 24 * 60 - 1);
  return `${String(Math.floor(clamped / 60)).padStart(2, "0")}:${String(clamped % 60).padStart(2, "0")}`;
}

/** "09:00" → "9:00 AM", the way US Facebook menus list times. */
export function display12(value: string): string {
  const total = minutesOf(value) ?? 0;
  const hour = Math.floor(total / 60) % 24;
  const minute = total % 60;
  return `${hour % 12 === 0 ? 12 : hour % 12}:${String(minute).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`;
}

const TIME = String.raw`(?:noon|midnight|\d{1,2}(?::\d{2})?\s*(?:[ap]\.?m\.?|[ap])?)`;
const TIME_RANGE = new RegExp(`(${TIME})\\s*(?:-|–|—|to|until|till)\\s*(${TIME})`, "i");

function meridiemIn(token: string): "am" | "pm" | undefined {
  const letters = token.replace(/[\d:\s.]/g, "").toLowerCase();
  return letters.startsWith("p") ? "pm" : letters.startsWith("a") ? "am" : undefined;
}

/** One day's text → "HH:MM-HH:MM" (24-hour), "Closed", or null. Overnight ranges return null. */
export function parseTimeRange(text: string): string | null {
  if (/\bclosed\b/i.test(text)) return "Closed";
  if (/\b(24 ?hours|24\/7|open all day)\b/i.test(text)) return "00:00-23:59";
  const match = TIME_RANGE.exec(text);
  if (!match) return null;
  const openRaw = match[1]!, closeRaw = match[2]!;
  const openMeridiem = meridiemIn(openRaw), closeMeridiem = meridiemIn(closeRaw);
  let open = minutesOf(openRaw, openMeridiem ?? (closeMeridiem === "am" ? "am" : undefined));
  let close = minutesOf(closeRaw);
  if (open == null || close == null) return null;
  // "9-5" and "10-2": a bare closing hour before the opening hour is in the afternoon.
  if (close <= open && !closeMeridiem && close + 12 * 60 > open) close += 12 * 60;
  // "1-5pm": a bare opening hour that still fits before a pm close is pm too ("9-5pm" stays 9 am).
  if (closeMeridiem === "pm" && !openMeridiem && open < 12 * 60 && open + 12 * 60 < close) open += 12 * 60;
  if (close <= open) return null;
  return `${hhmm(open)}-${hhmm(close)}`;
}

/** A schedule value → normalised slot, or null when it is not a time range or "Closed". */
export function normalizeSlot(value: string): string | null {
  const text = value.trim();
  if (!text) return null;
  if (/^\d{2}:\d{2}-\d{2}:\d{2}$/.test(text)) return text;
  return parseTimeRange(text);
}

// ---------- recognition ----------

const DAY_PATTERNS: [Weekday, RegExp][] = [
  ["monday", /^mon(day)?\b/i], ["tuesday", /^tue(s|sday)?\b/i], ["wednesday", /^wed(nesday)?\b/i],
  ["thursday", /^thu(r|rs|rsday)?\b/i], ["friday", /^fri(day)?\b/i], ["saturday", /^sat(urday)?\b/i],
  ["sunday", /^sun(day)?\b/i],
];

const ROW_SELECTOR = "[role='group'], [role='row'], fieldset, li, tr, [data-day]";
const TIME_LABEL = /\b(open|opens|opening|close|closes|closing|start|end|from|to|time)\b/i;

export interface HourRow {
  day: Weekday;
  row: Element;
  /** Opening then closing control, in page order. Empty while the day is switched off. */
  times: Element[];
  toggle?: Element;
}

function ownLabel(el: Element): string {
  const aria = el.getAttribute("aria-label");
  if (aria) return aria.trim();
  const labelledBy = el.getAttribute("aria-labelledby");
  const doc = el.ownerDocument;
  if (labelledBy && doc) {
    const text = labelledBy.split(/\s+/).map((id) => doc.getElementById(id)?.textContent ?? "").join(" ").trim();
    if (text) return text;
  }
  const legend = el.querySelector(":scope > legend, :scope > th, :scope > [role='rowheader'], :scope > span, :scope > strong, :scope > label");
  return (legend?.textContent ?? el.getAttribute("data-day") ?? "").replace(/\s+/g, " ").trim();
}

function dayOfLabel(label: string): Weekday | null {
  for (const [day, pattern] of DAY_PATTERNS) if (pattern.test(label)) return day;
  return null;
}

function controlLabel(el: Element): string {
  const doc = el.ownerDocument;
  const parts = [el.getAttribute("aria-label") ?? "", el.getAttribute("placeholder") ?? "", el.getAttribute("name") ?? ""];
  if (el.id && doc) for (const label of doc.querySelectorAll("label")) if (label.getAttribute("for") === el.id) parts.push(label.textContent ?? "");
  const wrapping = el.closest("label");
  if (wrapping) parts.push(wrapping.textContent ?? "");
  return parts.join(" ");
}

function looksLikeTimeSelect(el: Element): boolean {
  const options = Array.from(el.querySelectorAll("option"));
  return options.filter((option) => minutesOf((option.textContent ?? "").trim()) != null || minutesOf(option.getAttribute("value") ?? "") != null).length >= 4;
}

export function timeControlsIn(row: Element): Element[] {
  return Array.from(row.querySelectorAll("input, select, [role='combobox']")).filter((el) => {
    const type = (el.getAttribute("type") ?? "").toLowerCase();
    if (type === "time") return true;
    if (el.tagName === "SELECT") return looksLikeTimeSelect(el);
    if (["checkbox", "radio", "hidden", "file", "submit", "button"].includes(type)) return false;
    return TIME_LABEL.test(controlLabel(el));
  });
}

function toggleIn(row: Element): Element | undefined {
  return row.querySelector("input[type='checkbox'], [role='switch'], [role='checkbox']") ?? undefined;
}

/** Day rows under `root`, innermost first. A day named twice keeps its first row. */
export function recognizeHourRows(root: ParentNode, skip: (el: Element) => boolean = () => false): Map<Weekday, HourRow> {
  const rows = new Map<Weekday, HourRow>();
  const candidates = Array.from(root.querySelectorAll(ROW_SELECTOR)).filter((el) => !skip(el));
  for (const row of candidates) {
    const day = dayOfLabel(ownLabel(row));
    if (!day || rows.has(day)) continue;
    // Skip an outer container that wraps another day's row.
    if (candidates.some((other) => other !== row && row.contains(other) && dayOfLabel(ownLabel(other)))) continue;
    const times = timeControlsIn(row);
    const toggle = toggleIn(row);
    if (times.length !== 2 && !(times.length === 0 && toggle)) continue;
    rows.set(day, { day, row, times, toggle });
  }
  return rows;
}

export function isOn(el: Element): boolean {
  const role = el.getAttribute("role");
  if (role === "switch" || role === "checkbox") return el.getAttribute("aria-checked") === "true";
  return (el as HTMLInputElement).checked === true;
}

/** True when this toggle's "on" state means the day is closed ("Closed on Sunday"). */
export function toggleMeansClosed(el: Element): boolean {
  return /\bclosed\b/i.test(controlLabel(el));
}

export function dayIsOpen(row: HourRow): boolean {
  if (!row.toggle) return true;
  return toggleMeansClosed(row.toggle) ? !isOn(row.toggle) : isOn(row.toggle);
}

/** The time a control currently shows, in minutes, or null. */
export function timeShown(el: Element): number | null {
  if (el.tagName === "SELECT") {
    const select = el as HTMLSelectElement;
    const option = select.options[select.selectedIndex];
    if (!option) return null;
    return minutesOf(option.getAttribute("value") ?? "") ?? minutesOf((option.textContent ?? "").trim());
  }
  const value = String((el as HTMLInputElement).value ?? "").trim();
  return value ? minutesOf(value) : null;
}

/** What a recognised row shows now: "Closed", "HH:MM-HH:MM", or null. */
export function rowSlot(row: HourRow): string | null {
  if (!dayIsOpen(row)) return "Closed";
  if (row.times.length !== 2) return null;
  const open = timeShown(row.times[0]!), close = timeShown(row.times[1]!);
  if (open == null || close == null) return null;
  return `${hhmm(open)}-${hhmm(close)}`;
}
