// Document-to-pack extraction. A business brief (pasted notes, .txt, .md, .docx, or .pdf text) is
// turned into Facebook pack values in two passes:
//
// 1. A deterministic parser (regex and labelled lines). It needs nothing installed and is the only
//    pass when Ollama is not running. Contact facts (URL, email, phone, ZIP) come from here.
// 2. When the person has a local Ollama ready, the model reads the same text plus the parser's hits
//    and may fill gaps and refine the name, categories, bio, hours, and button. Every model value is
//    checked against the document: links, emails, phones, addresses, and hours must appear in it,
//    the bio must pass the Facebook grounding check and fit 101 characters, and the button must be
//    one Facebook offers. Anything else is set aside and named.
//
// Nothing here writes to Facebook. The result only fills the side panel's pack form, and reaches
// the Page through the usual plan, draft or stage, and Approve & Commit.
import type { FacebookPack, Weekday } from "../shims/facebook.ts";
import type { PlanIssue } from "../types.ts";
import { issue } from "../util.ts";
import { normalizeSlot, parseTimeRange, WEEK } from "../hours.ts";
import { acceptField, extractObject, type CopyRunner } from "./copy.ts";
import { bioLimit, fitBio } from "./facebook-copy.ts";

export const WEEKDAYS: Weekday[] = WEEK;
export { parseTimeRange };

/** Facebook's action button names Page Push will fill. The Page's own list still decides. */
export const ACTION_BUTTONS = [
  "Book now", "Contact us", "Learn more", "Shop now", "Sign up", "Send message", "Call now", "Send email", "Watch video",
];

export interface BriefHours {
  mode?: "Always open" | "Open on selected hours" | "No hours available";
  /** Per day: "HH:MM-HH:MM" (24-hour) or "Closed". */
  schedule?: Partial<Record<Weekday, string>>;
}

/** The ClientPack fields a brief can fill, named as the side panel and the model see them. */
export interface BriefFields {
  pageName?: string;
  categories?: string[];
  bio?: string;
  website?: string;
  phone?: string;
  email?: string;
  streetAddress?: string;
  city?: string;
  zip?: string;
  hours?: BriefHours;
  actionButtonLabel?: string;
  actionButtonUrl?: string;
}

export type BriefKey = keyof BriefFields;

export interface BriefResult {
  fields: BriefFields;
  /** Where each filled value came from. */
  sources: Partial<Record<BriefKey, "document" | "ollama">>;
  issues: PlanIssue[];
  usedModel: boolean;
}

/** Longest brief sent to the local model; the parser always reads all of it. */
export const BRIEF_MODEL_CHARS = 8000;

// ---------- deterministic parser ----------

const LABELS: Record<string, BriefKey> = {
  "page name": "pageName", "business name": "pageName", "business": "pageName", "company": "pageName",
  "company name": "pageName", "brand": "pageName", "name": "pageName", "organization": "pageName",
  "category": "categories", "categories": "categories", "industry": "categories", "type of business": "categories",
  "bio": "bio", "about": "bio", "about us": "bio", "intro": "bio", "tagline": "bio", "description": "bio", "summary": "bio",
  "website": "website", "web": "website", "site": "website", "url": "website", "homepage": "website",
  "phone": "phone", "phone number": "phone", "tel": "phone", "telephone": "phone", "call": "phone", "mobile": "phone",
  "email": "email", "e-mail": "email", "email address": "email",
  "address": "streetAddress", "street address": "streetAddress", "street": "streetAddress", "location": "streetAddress",
  "city": "city", "city/town": "city", "town": "city",
  "zip": "zip", "zip code": "zip", "postal code": "zip", "postcode": "zip",
  "hours": "hours", "business hours": "hours", "opening hours": "hours", "open": "hours",
  "action button": "actionButtonLabel", "button": "actionButtonLabel", "cta": "actionButtonLabel", "call to action": "actionButtonLabel",
  "booking link": "actionButtonUrl", "booking": "actionButtonUrl", "book online": "actionButtonUrl",
};

const US_STATES: Record<string, string> = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut",
  DE: "Delaware", DC: "District of Columbia", FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois",
  IN: "Indiana", IA: "Iowa", KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland",
  MA: "Massachusetts", MI: "Michigan", MN: "Minnesota", MS: "Mississippi", MO: "Missouri", MT: "Montana",
  NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey", NM: "New Mexico", NY: "New York",
  NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania",
  RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah",
  VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming",
};

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>"')\]]+/gi;
const PHONE = /(?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)|\d{2,4})[\s.-]?\d{3}[\s.-]?\d{3,4}\b/g;
const STREET = /\b\d{1,6}\s+(?:[NSEW]{1,2}\.?\s+)?(?:[A-Za-z0-9.'-]+\s+){0,4}?(?:St|Street|Ave|Avenue|Rd|Road|Blvd|Boulevard|Dr|Drive|Ln|Lane|Way|Ct|Court|Pl|Place|Pkwy|Parkway|Hwy|Highway|Ter|Terrace|Cir|Circle|Sq|Square|Loop|Trl|Trail)\b\.?(?:\s*(?:#|Suite|Ste\.?|Unit|Apt\.?)\s*[A-Za-z0-9-]+)?/i;
const CITY_STATE_ZIP = /([A-Za-z][A-Za-z .'-]{1,40}),\s*([A-Z]{2}|[A-Za-z][A-Za-z ]{2,20})\s+(\d{5}(?:-\d{4})?)\b/;

/** Reads a brief with regex and labelled lines. Works offline and never invents a value. */
export function parseBrief(text: string): BriefFields {
  const fields: BriefFields = {};
  const lines = text.replace(/\r\n?/g, "\n").split("\n").map((line) => line.replace(/^[\s>*•·-]+|\s+$/g, "")).filter(Boolean);
  const labelled = new Map<BriefKey, string>();
  for (const line of lines) {
    const match = /^([A-Za-z][A-Za-z /&-]{1,30}?)\s*[:\-–—]\s+(.+)$/.exec(line.replace(/^#+\s*/, ""));
    if (!match) continue;
    const key = LABELS[match[1]!.trim().toLowerCase()];
    if (key && !labelled.has(key)) labelled.set(key, match[2]!.trim());
  }

  // Contact facts.
  const email = (labelled.get("email") ?? "").match(EMAIL)?.[0] ?? text.match(EMAIL)?.[0];
  if (email) fields.email = email;
  const urls = [...text.matchAll(URL_RE)].map((m) => cleanUrl(m[0])).filter((url) => !email || !url.includes(email));
  const ctaLine = labelled.get("actionButtonLabel") ?? labelled.get("actionButtonUrl");
  const ctaUrl = ctaLine?.match(URL_RE)?.[0];
  if (ctaUrl) fields.actionButtonUrl = cleanUrl(ctaUrl);
  const siteLine = labelled.get("website")?.match(URL_RE)?.[0];
  const website = siteLine ? cleanUrl(siteLine) : urls.find((url) => url !== fields.actionButtonUrl && !/facebook\.com|instagram\.com|linkedin\.com|x\.com|twitter\.com/i.test(url));
  if (website) fields.website = website;
  const phone = pickPhone(labelled.get("phone")) ?? pickPhone(text);
  if (phone) fields.phone = phone;

  // Address.
  const addressSource = labelled.get("streetAddress") ?? lines.find((line) => STREET.test(line)) ?? "";
  const street = addressSource.match(STREET)?.[0];
  if (street) fields.streetAddress = street.replace(/\s+/g, " ").replace(/[,.]$/, "").trim();
  const place = CITY_STATE_ZIP.exec(addressSource) ?? CITY_STATE_ZIP.exec(text);
  if (place) {
    const city = place[1]!.replace(/^.*\d.*?,\s*/, "").trim();
    const state = place[2]!.trim();
    const full = US_STATES[state.toUpperCase()] ?? state;
    if (city && !STREET.test(city)) fields.city = `${city}, ${full}`;
    fields.zip = place[3]!;
  }
  if (labelled.get("city")) fields.city = labelled.get("city")!.replace(/,?\s*\d{5}(-\d{4})?$/, "").trim();
  const zipLine = labelled.get("zip")?.match(/[A-Z0-9][A-Z0-9 -]{2,10}/i)?.[0];
  if (zipLine) fields.zip = zipLine.trim();

  // Hours.
  const hours = parseHours(lines, labelled.get("hours"));
  if (hours) fields.hours = hours;

  // Name, categories, bio, action button.
  const name = labelled.get("pageName")
    ?? lines.find((line) => /^#\s+/.test(line))?.replace(/^#+\s*/, "")
    ?? firstTitleLine(lines);
  if (name) fields.pageName = name.replace(/\s+/g, " ").trim();
  const categories = labelled.get("categories")?.split(/[,;/|]/).map((item) => item.trim()).filter(Boolean).slice(0, 3);
  if (categories?.length) fields.categories = categories;
  const bio = labelled.get("bio") ?? firstDescription(lines, fields.pageName);
  if (bio) fields.bio = fitBio(bio, bioLimit());
  const button = ACTION_BUTTONS.find((label) => (ctaLine ?? "").toLowerCase().includes(label.toLowerCase()));
  if (button) fields.actionButtonLabel = button;
  if (!fields.actionButtonLabel && fields.actionButtonUrl && /book|appointment|schedul|reserv/i.test(ctaLine ?? "")) {
    fields.actionButtonLabel = "Book now";
  }
  return fields;
}

function cleanUrl(url: string): string {
  const trimmed = url.replace(/[.,;:!?]+$/, "");
  return /^www\./i.test(trimmed) ? "https:" + "//" + trimmed : trimmed;
}

function pickPhone(text: string | undefined): string | undefined {
  if (!text) return undefined;
  for (const match of text.matchAll(PHONE)) {
    const value = match[0].trim();
    const digits = value.replace(/\D/g, "");
    if (digits.length < 10 || digits.length > 15) continue;
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) continue;
    return value;
  }
  return undefined;
}

function firstTitleLine(lines: string[]): string | undefined {
  const first = lines[0];
  if (!first) return undefined;
  if (first.length > 75 || /[:@]|https?:\/\//.test(first) || /[.!?]$/.test(first) || first.split(/\s+/).length > 8) return undefined;
  return first;
}

function firstDescription(lines: string[], name: string | undefined): string | undefined {
  for (const line of lines) {
    if (name && line.replace(/^#+\s*/, "") === name) continue;
    if (/^[A-Za-z][A-Za-z /&-]{1,30}:\s/.test(line)) continue;
    if (/^#/.test(line) || line.length < 25) continue;
    if (EMAIL.test(line) || URL_RE.test(line)) { URL_RE.lastIndex = 0; continue; }
    URL_RE.lastIndex = 0;
    return line;
  }
  return undefined;
}

// ---------- hours ----------

const DAY_TOKENS: [RegExp, Weekday][] = [
  [/^mon(day)?\.?$/i, "monday"], [/^tue(s|sday)?\.?$/i, "tuesday"], [/^wed(nesday)?\.?$/i, "wednesday"],
  [/^thu(r|rs|rsday)?\.?$/i, "thursday"], [/^fri(day)?\.?$/i, "friday"], [/^sat(urday)?\.?$/i, "saturday"],
  [/^sun(day)?\.?$/i, "sunday"],
];

function dayOf(token: string): Weekday | null {
  for (const [pattern, day] of DAY_TOKENS) if (pattern.test(token.trim())) return day;
  return null;
}

/** Days named at the start of a line: "Mon-Fri", "Saturday & Sunday", "Weekdays", "Daily". */
function daysIn(head: string): Weekday[] {
  const text = head.toLowerCase();
  if (/\b(daily|every ?day|7 days)\b/.test(text)) return [...WEEKDAYS];
  if (/\bweekdays?\b/.test(text)) return WEEKDAYS.slice(0, 5);
  if (/\bweekends?\b/.test(text)) return WEEKDAYS.slice(5);
  const days = new Set<Weekday>();
  const range = /([a-z]{3,9}\.?)\s*(?:-|–|—|to|through|thru)\s*([a-z]{3,9}\.?)/i.exec(head);
  if (range) {
    const from = dayOf(range[1]!), to = dayOf(range[2]!);
    if (from && to) {
      let index = WEEKDAYS.indexOf(from);
      for (let guard = 0; guard < 7; guard += 1) {
        days.add(WEEKDAYS[index]!);
        if (WEEKDAYS[index] === to) break;
        index = (index + 1) % 7;
      }
    }
  }
  for (const token of head.split(/[\s,&/+]+|\band\b/i)) {
    const day = dayOf(token);
    if (day) days.add(day);
  }
  return WEEKDAYS.filter((day) => days.has(day));
}


function parseHours(lines: string[], labelled: string | undefined): BriefHours | null {
  const all = [labelled ?? "", ...lines].join("\n");
  if (/\b(open 24 hours|24\/7|always open|open around the clock)\b/i.test(all)) return { mode: "Always open" };
  const schedule: Partial<Record<Weekday, string>> = {};
  const candidates = labelled ? [...labelled.split(/[;|]/), ...lines] : lines;
  for (const raw of candidates) {
    const line = raw.replace(/^(hours|business hours|opening hours)\s*[:\-–—]\s*/i, "");
    // "Mon-Fri 9am-5pm", "Saturday: 10:00 - 14:00", "Sun closed".
    const split = /^([A-Za-z][A-Za-z ,.&/+–—-]*?)\s*[:\-–—]?\s+((?:closed|\d|noon|open 24).*)$/i.exec(line);
    if (!split) continue;
    const days = daysIn(split[1]!);
    if (!days.length) continue;
    const range = parseTimeRange(split[2]!);
    if (!range) continue;
    for (const day of days) if (!schedule[day]) schedule[day] = range;
  }
  if (!Object.keys(schedule).length) return null;
  return { mode: "Open on selected hours", schedule };
}

// ---------- local model refinement ----------

const MODEL_KEYS: BriefKey[] = [
  "pageName", "categories", "bio", "website", "phone", "email", "streetAddress", "city", "zip", "hours",
  "actionButtonLabel", "actionButtonUrl",
];

/**
 * Parser first, then the local model when a runner is given. The parser's contact facts win; the
 * model fills gaps and refines the name, categories, bio, hours, and button, each value checked
 * against the document.
 */
export async function extractBrief(text: string, runner?: CopyRunner): Promise<BriefResult> {
  const parsed = parseBrief(text);
  const sources: BriefResult["sources"] = {};
  for (const key of Object.keys(parsed) as BriefKey[]) sources[key] = "document";
  const issues: PlanIssue[] = [];
  if (!runner) return { fields: parsed, sources, issues, usedModel: false };
  if (/private key|begin [a-z ]*private|sk_live_|api[_ -]?key|password\s*[:=]/i.test(text)) {
    issues.push(issue("warning", "brief", "secret", "The brief looks like it holds a credential, so it was not sent to the local model. The offline parser was used."));
    return { fields: parsed, sources, issues, usedModel: false };
  }

  let reply = "";
  try {
    const result = await runner.complete({ system: SYSTEM, user: userPrompt(text, parsed), maxTokens: 900 });
    if (result.ok) reply = result.text;
    else issues.push(issue("warning", "model", result.code, `${result.message} The offline parser's values are shown.`));
  } catch {
    issues.push(issue("warning", "model", "runtime", "The local model did not answer. The offline parser's values are shown."));
  }
  const object = reply ? extractObject(reply) : null;
  if (reply && !object) issues.push(issue("warning", "model", "protocol", "The local model did not return JSON. The offline parser's values are shown."));
  if (!object) return { fields: parsed, sources, issues, usedModel: false };

  const fields: BriefFields = { ...parsed };
  for (const key of MODEL_KEYS) {
    if (!(key in object) || object[key] == null || object[key] === "") continue;
    const verdict = checkModelValue(key, object[key], text, parsed);
    if (!verdict.ok) {
      issues.push(issue("warning", key, "model-rejected", `The local model's ${LABEL[key]} was set aside (${verdict.reason}).`));
      continue;
    }
    const contactFact = key === "website" || key === "phone" || key === "email" || key === "zip" || key === "actionButtonUrl";
    if (contactFact && parsed[key] != null) continue;
    (fields as Record<string, unknown>)[key] = verdict.value;
    sources[key] = "ollama";
  }
  return { fields, sources, issues, usedModel: true };
}

const LABEL: Record<BriefKey, string> = {
  pageName: "Page name", categories: "categories", bio: "bio", website: "website", phone: "phone", email: "email",
  streetAddress: "street address", city: "city", zip: "ZIP", hours: "hours", actionButtonLabel: "action button",
  actionButtonUrl: "action button link",
};

const SYSTEM = [
  "You read a business brief and fill a Facebook Business Page form.",
  "Reply with one JSON object and nothing else.",
  "Copy names, links, emails, phone numbers, and addresses exactly as the brief writes them. Never invent one.",
  "Leave a key out when the brief does not say it.",
].join(" ");

function userPrompt(text: string, parsed: BriefFields): string {
  const brief = Array.from(text).slice(0, BRIEF_MODEL_CHARS).join("");
  return [
    "Brief:",
    brief,
    "",
    "Values an exact parser already found (keep them unless the brief clearly says otherwise):",
    JSON.stringify(parsed),
    "",
    "Return JSON with any of these keys:",
    `- pageName: the business name, at most 75 characters`,
    `- categories: up to 3 short Facebook Page categories, e.g. "Software Company"`,
    `- bio: one or two sentences, at most ${bioLimit()} characters, summarising the brief in plain words; no phone, email, link, or address`,
    `- website, phone, email, streetAddress, city (as "City, State"), zip`,
    `- hours: {"mode": "Always open" | "Open on selected hours", "schedule": {"monday": "09:00-17:00" or "Closed", ...}} using 24-hour times`,
    `- actionButtonLabel: one of ${ACTION_BUTTONS.join(", ")}`,
    `- actionButtonUrl: the link that button opens`,
  ].join("\n");
}

type Verdict = { ok: true; value: unknown } | { ok: false; reason: string };

function inDoc(doc: string, value: string): boolean {
  return doc.toLowerCase().includes(value.toLowerCase().trim());
}

/** Validates one model value against the brief. Exported for tests. */
export function checkModelValue(key: BriefKey, value: unknown, doc: string, parsed: BriefFields = {}): Verdict {
  const text = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  const digits = doc.replace(/\D/g, "");
  switch (key) {
    case "pageName":
      if (!text || Array.from(text).length > 75) return { ok: false, reason: "length" };
      return inDoc(doc.replace(/[.,]/g, ""), text.replace(/[.,]/g, "")) ? { ok: true, value: text } : { ok: false, reason: "not in the brief" };
    case "categories": {
      if (!Array.isArray(value)) return { ok: false, reason: "shape" };
      const items = value.filter((item): item is string => typeof item === "string").map((item) => item.trim()).filter(Boolean);
      if (!items.length || items.length > 3 || items.some((item) => item.length > 60 || /\d|https?:|@/.test(item))) return { ok: false, reason: "shape" };
      return { ok: true, value: items };
    }
    case "bio": {
      if (!text) return { ok: false, reason: "empty" };
      const fitted = fitBio(text, bioLimit());
      const accepted = acceptField("facebook", doc, { id: "bio", maxLength: bioLimit(), minLength: 10 }, fitted);
      return accepted.ok ? { ok: true, value: accepted.value } : { ok: false, reason: accepted.reason };
    }
    case "website":
    case "actionButtonUrl": {
      const url = cleanUrl(text);
      if (!/^https?:\/\/[^\s]+\.[^\s]+/i.test(url)) return { ok: false, reason: "not a link" };
      const bare = url.replace(/^https?:\/\//i, "").replace(/\/$/, "");
      return inDoc(doc, bare) ? { ok: true, value: url } : { ok: false, reason: "link not in the brief" };
    }
    case "email":
      return EMAIL.test(text) && inDoc(doc, text) ? { ok: true, value: text } : { ok: false, reason: "email not in the brief" };
    case "phone": {
      const own = text.replace(/\D/g, "");
      if (own.length < 7) return { ok: false, reason: "not a phone number" };
      return digits.includes(own.replace(/^1(?=\d{10}$)/, "")) ? { ok: true, value: text } : { ok: false, reason: "number not in the brief" };
    }
    case "streetAddress":
      return text && /\d/.test(text) && inDoc(doc, text.replace(/,.*$/, "")) ? { ok: true, value: text } : { ok: false, reason: "address not in the brief" };
    case "city": {
      const town = text.split(",")[0]!.trim();
      return town && inDoc(doc, town) ? { ok: true, value: text } : { ok: false, reason: "city not in the brief" };
    }
    case "zip":
      return /^[A-Z0-9][A-Z0-9 -]{2,10}$/i.test(text) && inDoc(doc, text) ? { ok: true, value: text } : { ok: false, reason: "ZIP not in the brief" };
    case "actionButtonLabel": {
      const match = ACTION_BUTTONS.find((label) => label.toLowerCase() === text.toLowerCase());
      return match ? { ok: true, value: match } : { ok: false, reason: "not a Facebook button" };
    }
    case "hours":
      return checkHours(value, doc, parsed.hours);
  }
}

function checkHours(value: unknown, doc: string, parsed?: BriefHours): Verdict {
  if (!value || typeof value !== "object") return { ok: false, reason: "shape" };
  const record = value as { mode?: unknown; schedule?: unknown };
  const mode = record.mode === "Always open" || record.mode === "Open on selected hours" || record.mode === "No hours available" ? record.mode : undefined;
  if (mode === "Always open") {
    return /24\/7|24 hours|always open|around the clock/i.test(doc) ? { ok: true, value: { mode } } : { ok: false, reason: "the brief does not say always open" };
  }
  if (!record.schedule || typeof record.schedule !== "object") return { ok: false, reason: "shape" };
  const schedule: Partial<Record<Weekday, string>> = {};
  for (const day of WEEKDAYS) {
    const raw = (record.schedule as Record<string, unknown>)[day];
    if (raw == null) continue;
    const slot = typeof raw === "string" ? (/^closed$/i.test(raw.trim()) ? "Closed" : parseTimeRange(raw)) : null;
    if (!slot) return { ok: false, reason: `${day} is not a time range` };
    if (slot !== "Closed") {
      // Each opening hour must be written in the brief in some form (9, 09, or 21 for 9 pm).
      const [open] = slot.split("-");
      const hour = Number(open!.slice(0, 2));
      const forms = [String(hour), String(hour).padStart(2, "0"), String(hour > 12 ? hour - 12 : hour)];
      if (!forms.some((form) => new RegExp(`(^|\\D)${form}(\\D|$)`).test(doc))) return { ok: false, reason: `${day}'s hours are not in the brief` };
    }
    schedule[day] = slot;
  }
  if (!Object.keys(schedule).length) return { ok: false, reason: "empty" };
  // A schedule the exact parser already read wins over the model's reading of it.
  if (parsed?.schedule && Object.keys(parsed.schedule).length) return { ok: true, value: parsed };
  return { ok: true, value: { mode: "Open on selected hours", schedule } };
}

// ---------- into the pack ----------

/** Pack paths each brief field fills. */
export const BRIEF_PATHS: Record<BriefKey, string> = {
  pageName: "page.name", categories: "page.categories", bio: "page.bio", website: "contact.website",
  phone: "contact.phone", email: "contact.email", streetAddress: "contact.address", city: "contact.city",
  zip: "contact.zip", hours: "hours", actionButtonLabel: "cta.type", actionButtonUrl: "cta.url",
};

/** Schema field ids a brief field feeds, for tier checks. */
const BRIEF_FIELD_IDS: Record<BriefKey, string> = {
  pageName: "pageName", categories: "categories", bio: "bio", website: "website", phone: "phone", email: "email",
  streetAddress: "address", city: "city", zip: "zip", hours: "hoursMode", actionButtonLabel: "ctaType", actionButtonUrl: "ctaUrl",
};

/**
 * Writes the brief's values into a copy of the pack, only for fields the tier covers. Returns the
 * keys filled and the keys left out because the tier does not cover them.
 */
export function applyBrief(pack: FacebookPack, fields: BriefFields, tierFieldIds: Set<string>): { pack: FacebookPack; filled: BriefKey[]; outOfTier: BriefKey[] } {
  const next = structuredClone(pack);
  const filled: BriefKey[] = [];
  const outOfTier: BriefKey[] = [];
  for (const key of Object.keys(fields) as BriefKey[]) {
    const value = fields[key];
    if (value == null || (Array.isArray(value) && !value.length)) continue;
    if (!tierFieldIds.has(BRIEF_FIELD_IDS[key])) {
      outOfTier.push(key);
      continue;
    }
    switch (key) {
      case "pageName": next.page = { ...next.page, name: value as string }; break;
      case "categories": next.page = { ...next.page, categories: (value as string[]).slice(0, 3) }; break;
      case "bio": next.page = { ...next.page, bio: value as string }; break;
      case "website": case "phone": case "email": case "city": case "zip":
        next.contact = { ...next.contact, [key]: value as string }; break;
      case "streetAddress": next.contact = { ...next.contact, address: value as string }; break;
      case "hours": {
        const hours = value as BriefHours;
        next.hours = { mode: hours.mode ?? "Open on selected hours", ...(hours.schedule ? { schedule: hours.schedule } : {}) };
        break;
      }
      case "actionButtonLabel": next.cta = { ...(next.cta ?? { type: "" }), type: value as string }; break;
      case "actionButtonUrl": next.cta = { ...(next.cta ?? { type: "" }), url: value as string }; break;
    }
    filled.push(key);
  }
  return { pack: next, filled, outOfTier };
}

export function briefLabel(key: BriefKey): string {
  return LABEL[key];
}
