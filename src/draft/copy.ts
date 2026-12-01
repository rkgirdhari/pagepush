import { appsumoSchema } from "../schema.ts";
import type { PlanIssue } from "../types.ts";
import type { TraceEvent } from "../debug.ts";
import { charLength, issue, wordCount } from "../util.ts";

export interface CopyField {
  id: string;
  maxLength: number;
  minLength?: number;
  minWords?: number;
  /** When set, the field is a list of this many strings. */
  items?: number;
  itemMaxLength?: number;
}

export interface DraftInput {
  platform: "devpost" | "appsumo" | "facebook";
  facts: string;
  fields: CopyField[];
}

export type ModelResult =
  | { ok: true; text: string }
  | { ok: false; code: "weights" | "tokenizer" | "timeout" | "protocol" | "runtime" | "secret"; message: string };

export interface CopyRunner {
  complete(input: { system: string; user: string; maxTokens: number }): Promise<ModelResult>;
}

export interface DraftOutcome {
  source: "qwen3" | "fallback" | "mixed";
  fields: Record<string, string | string[]>;
  issues: PlanIssue[];
  trace: TraceEvent[];
}

/** Read on use, not at import, so bundles that never draft AppSumo copy do not carry its schema. */
function banned(): string[] {
  return (appsumoSchema.rules?.voice as { banned?: string[] } | undefined)?.banned ?? [];
}
const SECRET = /private key|begin [a-z ]*private|sk_live_|sk_test_|api[_ -]?key|redemption code/i;

export async function draftCopy(input: DraftInput, runner: CopyRunner): Promise<DraftOutcome> {
  const trace: TraceEvent[] = [];
  const issues: PlanIssue[] = [];
  if (!input.facts.trim() || input.fields.length === 0) {
    issues.push(issue("error", "facts", "facts", "Drafting needs facts and at least one field."));
    trace.push({ phase: "model", code: "facts" });
    return { source: "fallback", fields: {}, issues, trace };
  }
  if (SECRET.test(input.facts)) {
    issues.push(issue("error", "facts", "secret", "Facts look like a secret. Nothing was sent to the model."));
    trace.push({ phase: "model", code: "secret" });
    return { source: "fallback", fields: {}, issues, trace };
  }

  const prompt = {
    system: systemPrompt(input.platform),
    user: userPrompt(input),
    maxTokens: Math.min(1024, 96 + input.fields.length * 80),
  };
  let modelText = "";
  try {
    const result = await runner.complete(prompt);
    if (!result.ok) {
      issues.push(issue("warning", "model", result.code, "The local model did not answer. Drafted from the facts instead."));
      trace.push({ phase: "model", code: result.code });
    } else {
      modelText = result.text;
      trace.push({ phase: "model", code: "answered" });
    }
  } catch {
    issues.push(issue("warning", "model", "runtime", "The local model did not answer. Drafted from the facts instead."));
    trace.push({ phase: "model", code: "runtime" });
  }

  const parsed = modelText ? extractObject(modelText) : null;
  if (modelText && !parsed) {
    issues.push(issue("warning", "model", "protocol", "The model did not return JSON. Drafted from the facts instead."));
    trace.push({ phase: "model", code: "protocol" });
  }

  const fields: Record<string, string | string[]> = {};
  let fromModel = 0;
  let fromFacts = 0;
  const sentences = splitFacts(input.facts);
  let cursor = 0;
  for (const field of input.fields) {
    const candidate = parsed ? parsed[field.id] : undefined;
    const accepted = acceptField(input.platform, input.facts, field, candidate);
    if (accepted.ok) {
      fields[field.id] = accepted.value;
      fromModel += 1;
      trace.push({ phase: "model", code: "accepted", fieldId: field.id });
      continue;
    }
    if (candidate !== undefined) {
      issues.push(issue("warning", field.id, "model-rejected", `The model draft for ${field.id} was rejected (${accepted.reason}).`));
      trace.push({ phase: "model", code: "rejected", fieldId: field.id });
    }
    const fallback = fallbackField(field, sentences, cursor);
    cursor = fallback.cursor;
    if (fallback.value == null) {
      issues.push(issue("error", field.id, "fallback-short", `The facts are too short to fill ${field.id}.`));
      trace.push({ phase: "model", code: "fallback-short", fieldId: field.id });
      continue;
    }
    fields[field.id] = fallback.value;
    fromFacts += 1;
    trace.push({ phase: "model", code: "fallback", fieldId: field.id });
  }

  const source = fromModel > 0 && fromFacts > 0 ? "mixed" : fromModel > 0 ? "qwen3" : "fallback";
  return { source, fields, issues, trace };
}

function systemPrompt(platform: DraftInput["platform"]): string {
  const voice = platform === "appsumo"
    ? ` Do not use these words: ${banned().join(", ")}.`
    : "";
  return [
    "You fill form copy a person will read before anything is submitted.",
    "Reply with one JSON object and no markdown.",
    "Use only the facts. Do not add cities, dates, prices, emails, or URLs that are not written in the facts.",
    "Do not use an em dash, an exclamation mark, or emoji.",
    voice,
  ].join(" ");
}

function userPrompt(input: DraftInput): string {
  const lines = input.fields.map((field) => {
    if (field.items) {
      const cap = field.itemMaxLength ?? field.maxLength;
      const words = field.minWords ? `, at least ${field.minWords} words` : "";
      return `- ${field.id}: an array of ${field.items} strings, each at most ${cap} characters${words}`;
    }
    const min = field.minLength ?? 1;
    const words = field.minWords ? `, at least ${field.minWords} words` : "";
    return `- ${field.id}: one string, ${min} to ${field.maxLength} characters${words}`;
  });
  return `Facts (the only source of names, numbers, and links):\n${input.facts.trim()}\n\nReturn a JSON object with these keys:\n${lines.join("\n")}`;
}

export function acceptField(
  platform: DraftInput["platform"],
  facts: string,
  field: CopyField,
  candidate: unknown,
): { ok: true; value: string | string[] } | { ok: false; reason: string } {
  if (field.items) {
    if (!Array.isArray(candidate) || candidate.length !== field.items || candidate.some((item) => typeof item !== "string")) {
      return { ok: false, reason: "shape" };
    }
    const cap = field.itemMaxLength ?? field.maxLength;
    const items = candidate.map((item) => clipWords(item, cap));
    for (const item of items) {
      const reason = rejectText(platform, facts, item, 1, cap, field.minWords);
      if (reason) return { ok: false, reason };
    }
    return { ok: true, value: items };
  }
  if (typeof candidate !== "string") return { ok: false, reason: "shape" };
  const text = clipWords(candidate, field.maxLength);
  const reason = rejectText(platform, facts, text, field.minLength ?? 1, field.maxLength, field.minWords);
  if (reason) return { ok: false, reason };
  return { ok: true, value: text };
}

function rejectText(
  platform: DraftInput["platform"],
  facts: string,
  text: string,
  minLength: number,
  maxLength: number,
  minWords: number | undefined,
): string | null {
  if (!text.trim()) return "empty";
  if (charLength(text) < minLength || charLength(text) > maxLength) return "length";
  if (minWords != null && wordCount(text) < minWords) return "words";
  const leak = leaked(text, facts);
  if (leak) return leak;
  if (platform === "facebook") {
    const reason = facebookUngrounded(text, facts);
    if (reason) return reason;
  } else if (ungrounded(text, facts)) {
    return "grounding";
  }
  if (platform === "appsumo") {
    if (text.includes("\u2014") || text.includes("!") || /\p{Extended_Pictographic}/u.test(text)) return "voice";
    for (const word of banned()) {
      if (new RegExp(`\\b${word}\\b`, "i").test(text)) return "voice";
    }
  }
  return null;
}

const STOP_WORDS = new Set([
  "a", "an", "the", "and", "or", "for", "to", "of", "in", "on", "with", "before", "after",
  "from", "by", "at", "is", "are", "it", "its", "as", "that", "this", "these", "those",
]);

function contentWords(text: string): string[] {
  return text.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 2 && !STOP_WORDS.has(word));
}

/**
 * Neutral words Facebook Page copy may use beyond the facts (greetings, calls to action). They
 * carry no claim, so they cannot invent a city, price, date, or service.
 */
export const FACEBOOK_VOCABULARY = [
  "welcome", "official", "page", "follow", "visit", "learn", "more", "now", "open", "today", "here",
  "news", "updates", "contact", "message", "call", "book", "see", "find", "get", "touch", "hello",
  "launch", "launching", "glad", "thanks", "you", "your", "our", "can", "will", "what", "how",
  "who", "why", "about", "new", "soon", "back", "every", "week", "questions", "help", "helps",
];

function ungrounded(text: string, facts: string, extra?: readonly string[]): boolean {
  const allowed = new Set([...contentWords(facts), ...(extra ?? [])]);
  const used = contentWords(text);
  return used.length === 0 || used.some((word) => !allowed.has(word));
}

/** Marketing claims a model likes to add. Each is allowed only when the facts already say it. */
const CLAIM_WORDS = [
  "award", "awards", "award-winning", "best", "leading", "top-rated", "certified", "licensed", "accredited",
  "insured", "guaranteed", "guarantee", "founded", "established", "since", "family-owned", "years", "decades",
  "voted", "rated", "nationwide", "worldwide", "international", "global", "official partner", "#1", "number one",
];

/** Capitalised words Facebook copy may use without the facts naming them. */
const NEUTRAL_NAMES = new Set(["facebook", "page", "i", "we", "our", "you", "your", "hello", "hi", "welcome"]);

/** Light stemming so "hours", "tracking", and "tracked" ground against "hour" and "track". */
function stem(word: string): string {
  return word.replace(/(ies)$/, "y").replace(/(ing|ed|es|s)$/, "").replace(/(.)\1$/, "$1");
}

/**
 * Facebook copy may paraphrase and summarise the facts. It is set aside only when it adds
 * something a person would have to verify:
 * - a number, phone, ZIP, or street number that is not in the facts ("number");
 * - a proper name (a capitalised word mid-sentence) that the facts do not contain ("name");
 * - a marketing claim (award, certified, since 1998, family-owned, ...) the facts do not make ("claim");
 * - copy that is mostly about something else: under 40% of its content words grounded ("grounding").
 * URLs, emails, dates, and prices are checked before this, in leaked().
 */
export function facebookUngrounded(text: string, facts: string): string | null {
  const factsLower = facts.toLowerCase();
  const factDigits = new Set(facts.match(/\d+/g) ?? []);
  const factDigitsJoined = facts.replace(/\D/g, "");
  for (const run of text.match(/\d+/g) ?? []) {
    if (!factDigits.has(run) && !factDigitsJoined.includes(run)) return "number";
  }
  for (const claim of CLAIM_WORDS) {
    const pattern = new RegExp(`(^|[^a-z0-9#-])${claim.replace(/[#-]/g, "\\$&")}($|[^a-z0-9-])`, "i");
    if (pattern.test(text) && !pattern.test(facts)) return "claim";
  }
  for (const sentence of text.split(/(?<=[.!?:])\s+|\n+/)) {
    const words = sentence.match(/[\p{L}][\p{L}'’.&-]*/gu) ?? [];
    // The first word of a sentence is capitalised anyway; every later capitalised word is a name.
    for (const word of words.slice(1)) {
      const bare = word.replace(/[.'’]+$/, "");
      if (!/^\p{Lu}/u.test(bare)) continue;
      const lower = bare.toLowerCase();
      if (NEUTRAL_NAMES.has(lower) || FACEBOOK_VOCABULARY.includes(lower)) continue;
      if (!factsLower.includes(lower)) return "name";
    }
  }
  const allowed = new Set([...contentWords(facts), ...FACEBOOK_VOCABULARY].map(stem));
  const used = contentWords(text).map(stem);
  if (!used.length) return "grounding";
  const grounded = used.filter((word) => allowed.has(word)).length;
  return grounded / used.length >= 0.4 ? null : "grounding";
}

function leaked(text: string, facts: string): string | null {
  for (const url of text.match(/https?:\/\/[^\s)"']+/g) ?? []) {
    if (!facts.includes(url.replace(/[.,]$/, ""))) return "url";
  }
  for (const email of text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) ?? []) {
    if (!facts.toLowerCase().includes(email.toLowerCase())) return "email";
  }
  for (const date of text.match(/\d{4}-\d{2}-\d{2}/g) ?? []) {
    if (!facts.includes(date)) return "date";
  }
  for (const money of text.match(/\$\s?\d[\d,]*/g) ?? []) {
    const digits = money.replace(/[^\d]/g, "");
    if (!facts.includes(digits)) return "price";
  }
  return null;
}

function fallbackField(
  field: CopyField,
  sentences: string[],
  cursor: number,
): { value: string | string[] | null; cursor: number } {
  if (field.items) {
    const cap = field.itemMaxLength ?? field.maxLength;
    const items: string[] = [];
    let next = cursor;
    for (let index = 0; index < field.items; index += 1) {
      const sentence = sentences[next];
      if (!sentence) return { value: null, cursor: next };
      const clipped = clipWords(sentence, cap);
      if (field.minWords && wordCount(clipped) < field.minWords) return { value: null, cursor: next };
      items.push(clipped);
      next += 1;
    }
    return { value: items, cursor: next };
  }
  const parts: string[] = [];
  let next = cursor;
  while (next < sentences.length) {
    parts.push(sentences[next] ?? "");
    next += 1;
    const joined = clipWords(parts.join(" "), field.maxLength);
    const longEnough = charLength(joined) >= (field.minLength ?? 1);
    const enoughWords = field.minWords == null || wordCount(joined) >= field.minWords;
    if (longEnough && enoughWords) return { value: joined, cursor: next };
  }
  return { value: null, cursor };
}

function clipWords(value: string, max: number): string {
  const flat = value.replace(/\s+/g, " ").trim();
  if (charLength(flat) <= max) return flat;
  const cut = Array.from(flat).slice(0, max).join("");
  const boundary = cut.lastIndexOf(" ");
  return (boundary > 0 ? cut.slice(0, boundary) : cut).trim();
}

/**
 * Removes a model's reasoning trace before anything is measured or checked: <think>…</think> and
 * <thinking>…</thinking> blocks (qwen3, qwen3.5, deepseek-r1), an unclosed <think> up to the answer,
 * and Ollama's "Thinking... / ...done thinking." CLI framing.
 */
export function stripThinking(text: string): string {
  let out = text.replace(/<(think|thinking)>[\s\S]*?<\/\1>/gi, "");
  out = out.replace(/^\s*Thinking\.\.\.[\s\S]*?\.\.\.done thinking\.?/i, "");
  const open = out.search(/<(think|thinking)>/i);
  if (open >= 0) {
    const brace = out.indexOf("{", open);
    out = brace >= 0 ? out.slice(0, open) + out.slice(brace) : out.slice(0, open);
  }
  return out.replace(/<\/?(think|thinking)>/gi, "").trim();
}

export function extractObject(raw: string): Record<string, unknown> | null {
  const text = stripThinking(raw);
  const start = text.indexOf("{");
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escape = false;
  for (let index = start; index < text.length; index += 1) {
    const ch = text[index];
    if (inString) {
      if (escape) escape = false;
      else if (ch === "\\") escape = true;
      else if (ch === "\"") inString = false;
      continue;
    }
    if (ch === "\"") inString = true;
    else if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        try {
          const parsed = JSON.parse(text.slice(start, index + 1)) as unknown;
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

function splitFacts(facts: string): string[] {
  return facts
    .split(/\n+|(?<=[.])\s+/)
    .map((part) => part.trim())
    .filter(Boolean);
}
