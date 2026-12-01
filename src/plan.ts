import type { Action, Control, FieldSchema, FillPlan, PlanIssue, PlatformSchema } from "./types.ts";
import {
  bindPage,
  ensureId,
  findSection,
  inputsByLabel,
  isButtonControl,
  labelMatches,
  locate,
  radioText,
  radiosIn,
  tokenLanded,
  widgetOf,
  type Page,
} from "./bind.ts";
import { asStringList, effectiveMax, isBlank, validateField } from "./validate.ts";
import { clip, getPath, issue, labelKey, sha256 } from "./util.ts";
import { normalizeSlot, recognizeHourRows, WEEK } from "./hours.ts";

export interface PlanDraft {
  schema: PlatformSchema;
  page: Page;
  pack: Record<string, unknown>;
  actions: Action[];
  errors: PlanIssue[];
  warnings: PlanIssue[];
  gates: FillPlan["gates"];
  deferred: string[];
  notes: string[];
  matched: Set<string>;
  /** Section each `within` field resolved to, or null when it is not on this page. */
  scopes: Map<string, Element | null>;
  /** Sections claimed by `within` fields. Other fields do not bind inside them. */
  fences: Element[];
}

interface BuildInput {
  schema: PlatformSchema;
  document: Document;
  pack: Record<string, unknown>;
  pageUrl: string;
  extraIssues?: PlanIssue[];
  /** Overrides the schema offer (a service tier). It is part of the plan hash. */
  offer?: PlatformSchema["offer"];
  /** Errors returned here refuse the page: the plan carries them and no actions. */
  guard?: (page: Page) => PlanIssue[];
  onUnmapped?: (control: Control, draft: PlanDraft) => void;
  after?: (draft: PlanDraft) => void;
}

export function buildPlan(input: BuildInput): FillPlan {
  const draft: PlanDraft = {
    schema: input.schema,
    page: bindPage(input.document),
    pack: input.pack,
    actions: [],
    errors: [],
    warnings: [],
    gates: [],
    deferred: [],
    notes: [],
    matched: new Set<string>(),
    scopes: new Map<string, Element | null>(),
    fences: [],
  };
  for (const item of input.extraIssues ?? []) {
    if (item.level === "error") draft.errors.push(item);
    else draft.warnings.push(item);
  }

  if (draft.page.password) {
    draft.errors.push(issue("error", "page", "sign-in", "Sign in yourself, then run the shim on the open submission form."));
    return finish(input, draft);
  }
  const refusals = (input.guard?.(draft.page) ?? []).filter((item) => item.level === "error");
  if (refusals.length) {
    draft.errors.push(...refusals);
    return finish(input, draft);
  }
  if (draft.page.captcha) {
    draft.gates.push({
      code: "captcha",
      message: "Solve the captcha on the page. The shim leaves it for you.",
    });
  }

  resolveScopes(draft);
  for (const field of input.schema.fields) planField(draft, field);
  for (const control of draft.page.controls) {
    if (draft.matched.has(control.id)) continue;
    if (isButtonControl(control) || control.type === "hidden") continue;
    if (control.type === "radio" && !control.required) continue;
    input.onUnmapped?.(control, draft);
  }
  input.after?.(draft);
  return finish(input, draft);
}

function planField(draft: PlanDraft, field: FieldSchema): void {
  if (field.control === "pricing" || field.control === "features" || field.control === "faq") {
    planSection(draft, field);
    return;
  }
  if (field.control === "file") {
    planFile(draft, field);
    return;
  }
  if (field.control === "choice") {
    planChoice(draft, field);
    return;
  }
  if (field.control === "hours") {
    planHours(draft, field);
    return;
  }
  const control = findControl(draft, field);
  if (!control) {
    draft.deferred.push(field.id);
    return;
  }
  draft.matched.add(control.id);
  // Facebook keeps Save and Post aria-disabled until the drafted text registers. Such a commit
  // button is planned; executeCommit waits for it to enable and refuses if it never does. A
  // natively disabled button stays locked.
  const enablesAfterDraft = field.control === "button" && field.phase === "commit" && !control.element.hasAttribute("disabled");
  if (control.disabled && !enablesAfterDraft) {
    draft.warnings.push(issue("warning", field.id, "locked", `${field.labels[0]} is locked on this page and was left alone.`));
    return;
  }
  if (field.control === "checkbox" || field.control === "button") {
    planCommitControl(draft, field, control);
    return;
  }
  if (field.control === "invites") {
    planInvites(draft, field, control);
    return;
  }
  const value = getPath(draft.pack, field.path);
  if (isBlank(value)) {
    if (field.required) draft.errors.push(issue("error", field.id, "required", `${field.labels[0]} is required on this page.`));
    return;
  }
  const prepared = prepareValue(field, value);
  const problems = validateField(field, prepared, effectiveMax(field, control.maxLength));
  problems.forEach((problem) => (problem.level === "error" ? draft.errors : draft.warnings).push(problem));
  if (problems.some((problem) => problem.level === "error")) return;
  if (field.control === "tokens" && field.taxonomy) {
    const missing = missingTokens(control, asStringList(prepared) ?? []);
    if (missing.length) {
      draft.errors.push(issue("error", field.id, "taxonomy-miss", `${field.labels[0]} has no option for ${missing.join(", ")}.`));
      return;
    }
  }
  if (field.control === "select" && typeof prepared === "string" && !selectHas(control, prepared)) {
    draft.errors.push(issue("error", field.id, "option-miss", `${field.labels[0]} has no option for ${prepared}.`));
    return;
  }
  if (blocked(draft, field.id)) return;
  const kind = field.control;
  if (kind === "lines") {
    const lines = asStringList(prepared) ?? [];
    draft.actions.push(action({
      id: field.id,
      phase: "draft",
      kind,
      label: field.labels[0] ?? field.id,
      controlId: control.id,
      value: { lines, label: matchedLabel(control, field), addLabel: field.addLabel },
    }));
    return;
  }
  draft.actions.push(action({
    id: field.id,
    phase: field.phase === "commit" ? "commit" : "draft",
    kind,
    label: matchedLabel(control, field),
    controlId: control.id,
    value: prepared,
  }));
}

function planCommitControl(draft: PlanDraft, field: FieldSchema, control: Control): void {
  const value = getPath(draft.pack, field.path);
  if (value === true && !blocked(draft, field.id)) {
    draft.actions.push(action({
      id: field.id,
      phase: "commit",
      kind: field.control,
      label: matchedLabel(control, field),
      controlId: control.id,
      value: true,
    }));
    return;
  }
  if (field.required) {
    draft.errors.push(issue("error", field.id, "required", `${field.labels[0]} is required before submit.`));
  }
}

function planInvites(draft: PlanDraft, field: FieldSchema, control: Control): void {
  const emails = asStringList(getPath(draft.pack, field.path)) ?? [];
  if (!emails.length) return;
  const problems = validateField(field, emails);
  problems.forEach((problem) => (problem.level === "error" ? draft.errors : draft.warnings).push(problem));
  if (problems.some((problem) => problem.level === "error") || blocked(draft, field.id)) return;
  draft.actions.push(action({
    id: field.id,
    phase: "commit",
    kind: "invites",
    label: field.labels[0] ?? "Teammates",
    controlId: control.id,
    value: { emails, addLabel: field.addLabel ?? "Invite" },
  }));
}

/**
 * Per-day opening times. Planned only when the pack asks for "Open on selected hours" and every
 * configured day has a recognised row; otherwise nothing is staged and the copy-paste note stays.
 */
function planHours(draft: PlanDraft, field: FieldSchema): void {
  const schedule = getPath(draft.pack, field.path);
  const mode = getPath(draft.pack, "hours.mode");
  if (!schedule || typeof schedule !== "object" || labelKey(String(mode ?? "")) !== labelKey("Open on selected hours")) return;
  const wanted: Record<string, string> = {};
  for (const day of WEEK) {
    const raw = (schedule as Record<string, unknown>)[day];
    if (typeof raw !== "string" || !raw.trim()) continue;
    const slot = normalizeSlot(raw);
    if (!slot) {
      draft.errors.push(issue("error", field.id, "hours-format", `${day[0]!.toUpperCase()}${day.slice(1)}: "${raw}" is not a time range like 9:00-17:00 or "Closed".`));
      return;
    }
    wanted[day] = slot;
  }
  if (!Object.keys(wanted).length) return;
  const rows = recognizeHourRows(draft.page.document, (el) => draft.fences.some((fence) => fence.contains(el)));
  if (!rows.size) {
    draft.deferred.push(field.id);
    return;
  }
  const unrecognised = Object.keys(wanted).filter((day) => {
    const row = rows.get(day as (typeof WEEK)[number]);
    if (!row) return true;
    // A closed day needs a switch; open times need two time controls or a switch that reveals them.
    return wanted[day] === "Closed" ? !row.toggle : row.times.length !== 2 && !row.toggle;
  });
  if (unrecognised.length) {
    draft.warnings.push(issue("warning", field.id, "hours-unrecognized", `The hours editor on this view does not match what Page Push recognises (${unrecognised.join(", ")}). Set the times by hand from the copy-paste hours note.`));
    draft.deferred.push(field.id);
    return;
  }
  const first = rows.values().next().value!.row;
  let container: Element = first.parentElement ?? first;
  while (container.parentElement && [...rows.values()].some((row) => !container.contains(row.row))) container = container.parentElement;
  const containerId = ensureId(container, `pp-${field.id}`);
  claim(draft, container);
  if (blocked(draft, field.id)) return;
  draft.actions.push(action({
    id: field.id,
    phase: "draft",
    kind: "hours",
    label: field.labels[0] ?? "Hours",
    controlId: containerId,
    sectionId: containerId,
    value: { days: wanted },
  }));
}

function planChoice(draft: PlanDraft, field: FieldSchema): void {
  const scope = scopeOf(draft, field);
  if (scope === null) {
    draft.deferred.push(field.id);
    return;
  }
  const group = findSection(draft.page.document, field.labels, scope);
  const radios = group ? radiosIn(group) : [];
  if (!group || !radios.length) {
    draft.deferred.push(field.id);
    return;
  }
  const groupId = ensureId(group, `pp-${field.id}`);
  claim(draft, group);
  const value = getPath(draft.pack, field.path);
  if (isBlank(value)) {
    if (field.required) draft.errors.push(issue("error", field.id, "required", `${field.labels[0]} is required on this page.`));
    return;
  }
  if (typeof value !== "string") {
    draft.errors.push(issue("error", field.id, "type", `${field.labels[0]} must be one option, as text.`));
    return;
  }
  const wanted = value.trim();
  const problems = validateField(field, wanted);
  problems.forEach((problem) => (problem.level === "error" ? draft.errors : draft.warnings).push(problem));
  if (problems.some((problem) => problem.level === "error")) return;
  const offered = radios.some((radio) =>
    labelKey(radioText(radio)) === labelKey(wanted) || labelKey(radio.getAttribute("value") ?? "") === labelKey(wanted),
  );
  if (!offered) {
    draft.errors.push(issue("error", field.id, "option-miss", `${field.labels[0]} has no option for ${wanted}.`));
    return;
  }
  if (blocked(draft, field.id)) return;
  draft.actions.push(action({
    id: field.id,
    phase: field.phase === "commit" ? "commit" : "draft",
    kind: "choice",
    label: field.labels[0] ?? field.id,
    controlId: groupId,
    sectionId: groupId,
    value: wanted,
  }));
}

function planFile(draft: PlanDraft, field: FieldSchema): void {
  const control = findControl(draft, field);
  if (!control) {
    draft.deferred.push(field.id);
    return;
  }
  draft.matched.add(control.id);
  if (field.required) {
    draft.gates.push({
      code: "file",
      fieldId: field.id,
      controlId: control.id,
      message: `Attach ${field.labels[0]} before submit.`,
    });
  } else {
    draft.notes.push(`${field.labels[0]}: attach the file yourself`);
  }
}

function planSection(draft: PlanDraft, field: FieldSchema): void {
  const section = findSection(draft.page.document, field.labels);
  if (!section) {
    draft.deferred.push(field.id);
    return;
  }
  const sectionId = ensureId(section, `pp-${field.id}`);
  claim(draft, section);
  if (blocked(draft, field.id)) return;
  const value = getPath(draft.pack, field.path);
  if (value == null) {
    if (field.required) draft.errors.push(issue("error", field.id, "required", `${field.labels[0]} is required on this page.`));
    return;
  }
  if (field.control === "pricing") {
    const payload = pricingPayload(draft.schema, value);
    if (!payload) {
      draft.errors.push(issue("error", field.id, "shape", "Pricing needs a model, tiers, and feature rows."));
      return;
    }
    draft.actions.push(action({
      id: field.id,
      phase: "draft",
      kind: "pricing",
      label: field.labels[0] ?? "Pricing",
      controlId: sectionId,
      sectionId,
      value: payload,
    }));
    return;
  }
  if (field.control === "features") {
    const payload = featurePayload(draft.schema, value);
    if (!payload) {
      draft.errors.push(issue("error", field.id, "shape", "Highlighted features need a header and stories."));
      return;
    }
    draft.actions.push(action({
      id: field.id,
      phase: "draft",
      kind: "features",
      label: field.labels[0] ?? "Highlighted features",
      controlId: sectionId,
      sectionId,
      value: payload,
    }));
    return;
  }
  const payload = faqPayload(draft.schema, value);
  if (!payload) {
    draft.errors.push(issue("error", field.id, "shape", "FAQ needs question and answer pairs."));
    return;
  }
  draft.actions.push(action({
    id: field.id,
    phase: "draft",
    kind: "faq",
    label: field.labels[0] ?? "FAQ",
    controlId: sectionId,
    sectionId,
    value: payload,
  }));
}

let planSequence = 0;

function finish(input: BuildInput, draft: PlanDraft): FillPlan {
  if (planSequence >= Number.MAX_SAFE_INTEGER) throw new Error("Plan instance limit reached; reload the extension.");
  const sequence = ++planSequence;
  // The document counter survives content-script reinjection; navigation time separates tabs
  // and new documents without randomness or exposing form values.
  const marker = "data-pagepush-plan-sequence";
  const previous = Number(input.document.documentElement.getAttribute(marker) ?? "0");
  if (!Number.isSafeInteger(previous) || previous < 0 || previous >= Number.MAX_SAFE_INTEGER) throw new Error("Invalid plan sequence; reload the page.");
  const documentSequence = previous + 1;
  input.document.documentElement.setAttribute(marker, String(documentSequence));
  const instance = `${input.document.defaultView?.performance.timeOrigin ?? 0}:${documentSequence}:${sequence}`;
  const preview = [...draft.actions.map((item) => item.preview), ...draft.notes];
  const planHash = sha256({
    ...(input.offer ? { offer: input.offer } : {}),
    platform: input.schema.id,
    pageUrl: input.pageUrl,
    notes: draft.notes,
    actions: draft.actions.map((item) => ({
      id: item.id,
      phase: item.phase,
      kind: item.kind,
      label: item.label,
      value: item.value,
      preview: item.preview,
    })),
  });
  const plan: FillPlan = {
    platform: input.schema.id,
    offer: input.offer ?? input.schema.offer,
    pageUrl: input.pageUrl,
    actions: draft.actions,
    deferred: draft.deferred,
    errors: draft.errors,
    warnings: draft.warnings,
    gates: draft.gates,
    preview,
    planHash,
  };
  bindPlanIdentity(plan, input.document, instance);
  return plan;
}

interface TargetIdentity {
  element: Element | null;
  scope: Element | null;
  labels: Map<string, Element[]>;
  radios: Element[];
  buttons: Element[];
  options: Element[];
}

interface PlanIdentity {
  instance: string;
  doc: Document;
  documentUrl: string | undefined;
  targets: Map<Action, TargetIdentity>;
  gates: Map<string, Element | null>;
}

// DOM references stay in the content process; neither the plan nor its messages contain page data.
const identities = new WeakMap<FillPlan, PlanIdentity>();

function bindPlanIdentity(plan: FillPlan, doc: Document, instance: string): void {
  const targets = new Map<Action, TargetIdentity>();
  for (const action of plan.actions) {
    const element = locate(doc, action.controlId);
    let scope = element;
    if (element && ["tokens", "tags", "invites"].includes(action.kind)) scope = widgetOf(element);
    if (action.kind === "lines") scope = doc.documentElement;
    const labels = new Map<string, Element[]>();
    const payload = action.value && typeof action.value === "object" ? action.value as Record<string, unknown> : {};
    const labelValues = action.kind === "lines" ? [payload.label] :
      ["pricing", "features", "faq"].includes(action.kind) && payload.labels && typeof payload.labels === "object"
        ? Object.values(payload.labels as Record<string, unknown>) : [];
    if (scope) for (const label of labelValues) {
      if (typeof label === "string") labels.set(label, inputsByLabel(scope, label));
    }
    const radios = ["choice", "pricing"].includes(action.kind) && element ? radiosIn(element) : [];
    const buttons = scope ? Array.from(scope.querySelectorAll("button")) : [];
    const listId = element?.getAttribute("aria-controls");
    const list = listId ? doc.getElementById(listId) : scope?.querySelector("[role='listbox']");
    const options = action.kind === "tokens" && list ? Array.from(list.querySelectorAll("[role='option']")) : [];
    targets.set(action, { element, scope, labels, radios, buttons, options });
  }
  const gates = new Map<string, Element | null>();
  for (const gate of plan.gates) if (gate.controlId) gates.set(gate.controlId, locate(doc, gate.controlId));
  identities.set(plan, { instance, doc, documentUrl: doc.defaultView?.location.href, targets, gates });
}

export function planInstanceId(plan: FillPlan): string | undefined {
  return identities.get(plan)?.instance;
}

/** False for a copied plan, navigation, duplicate IDs, or any replaced planned target. */
export function planTargetValid(doc: Document, plan: FillPlan, action?: Action, target?: Element): boolean {
  const identity = identities.get(plan);
  if (!identity || identity.doc !== doc || identity.documentUrl !== doc.defaultView?.location.href) return false;
  if (!action) return true;
  const binding = identity.targets.get(action);
  const original = binding?.element;
  if (!binding || !original || !original.isConnected || locate(doc, action.controlId) !== original) return false;
  if (binding.scope && !binding.scope.isConnected) return false;
  for (const [label, originals] of binding.labels) {
    const current = inputsByLabel(binding.scope!, label);
    if (originals.some((el, index) => current[index] !== el)) return false;
  }
  if (binding.radios.length) {
    const current = radiosIn(original);
    if (binding.radios.some((el, index) => current[index] !== el)) return false;
  }
  if (!target) return true;
  if (target.ownerDocument !== doc || !target.isConnected) return false;
  if (target === original) return true;
  if (target.tagName === "BUTTON") return binding.buttons.includes(target) && binding.scope?.contains(target) === true;
  if (action.kind === "tokens" && target.getAttribute("role") === "option") {
    const listId = original.getAttribute("aria-controls");
    const list = listId ? doc.getElementById(listId) : binding.scope?.querySelector("[role='listbox']");
    if (!list?.contains(target)) return false;
    const keys = [target.getAttribute("data-slug"), target.getAttribute("value"), target.textContent]
      .filter((value): value is string => Boolean(value)).map(labelKey);
    const prior = binding.options.filter((option) => [option.getAttribute("data-slug"), option.getAttribute("value"), option.textContent]
      .some((value) => value && keys.includes(labelKey(value))));
    return prior.length === 0 || prior.includes(target);
  }
  return binding.scope?.contains(target) === true;
}

export function planGateValid(doc: Document, plan: FillPlan, id: string): boolean {
  const identity = identities.get(plan);
  const original = identity?.gates.get(id);
  return planTargetValid(doc, plan) && original != null && original.isConnected && locate(doc, id) === original;
}

function claim(draft: PlanDraft, root: Element): void {
  for (const control of draft.page.controls) {
    if (root.contains(control.element)) draft.matched.add(control.id);
  }
}

function blocked(draft: PlanDraft, fieldId: string): boolean {
  return draft.errors.some((item) => item.fieldId === fieldId && item.level === "error");
}

function resolveScopes(draft: PlanDraft): void {
  for (const field of draft.schema.fields) {
    if (!field.within?.length) continue;
    const section = findSection(draft.page.document, field.within);
    draft.scopes.set(field.id, section);
    if (section && !draft.fences.includes(section)) draft.fences.push(section);
  }
}

/** The section a field must bind inside: undefined for the whole page, null when its section is absent. */
function scopeOf(draft: PlanDraft, field: FieldSchema): Element | null | undefined {
  if (!field.within?.length) return undefined;
  return draft.scopes.get(field.id) ?? null;
}

function findControl(draft: PlanDraft, field: FieldSchema): Control | undefined {
  const scope = scopeOf(draft, field);
  if (scope === null) return undefined;
  const candidates = draft.page.controls.filter((control) => {
    if (!fits(control, field.control)) return false;
    if (scope) return scope.contains(control.element);
    return !draft.fences.some((fence) => fence.contains(control.element));
  });
  const exact = candidates.filter((control) => labelMatches(control, field.labels, "exact"));
  const pool = exact.length
    ? exact
    : candidates.filter((control) => labelMatches(control, field.labels, field.match ?? "exact", field.words));
  if (!pool.length) return undefined;
  return field.pick === "last" ? pool[pool.length - 1] : pool[0];
}

function fits(control: Control, kind: string): boolean {
  switch (kind) {
    case "checkbox":
      return control.type === "checkbox";
    case "file":
      return control.type === "file";
    case "button":
      return isButtonControl(control);
    case "select":
      return control.tag === "SELECT";
    case "textarea":
      return control.tag === "TEXTAREA" || control.editable;
    case "tags":
    case "tokens":
    case "lines":
    case "invites":
    case "text":
    case "url":
    case "email":
    case "date":
      return isTextual(control);
    default:
      return false;
  }
}

function isTextual(control: Control): boolean {
  if (control.editable || control.role === "combobox") return true;
  if (control.tag === "TEXTAREA") return true;
  if (control.tag !== "INPUT") return false;
  return !["checkbox", "radio", "file", "password", "hidden", "submit", "button"].includes(control.type);
}

function prepareValue(field: FieldSchema, value: unknown): unknown {
  if (field.control === "lines" || field.control === "tags" || field.control === "tokens" || field.control === "invites") {
    return asStringList(value) ?? value;
  }
  if (typeof value === "string") return value.trim();
  return value;
}

function matchedLabel(control: Control, field: FieldSchema): string {
  const exact = control.rawLabels.find((raw) => field.labels.some((label) => labelKey(label) === labelKey(raw)));
  return exact ?? control.rawLabels[0] ?? field.labels[0] ?? field.id;
}

function missingTokens(control: Control, tokens: string[]): string[] {
  const options = listedOptions(control);
  if (!options.length) return [];
  // A value already picked (a chip) is no longer listed as an option, but it is not missing.
  const widget = widgetOf(control.element);
  return tokens.filter((token) => !tokenLanded(widget, token) && !options.some((option) => optionMatchesToken(option, token)));
}

function listedOptions(control: Control): Element[] {
  const listId = control.element.getAttribute("aria-controls");
  const doc = control.element.ownerDocument;
  const list = listId && doc ? doc.getElementById(listId) : null;
  if (!list) return [];
  return Array.from(list.querySelectorAll("[role='option']"));
}

function optionMatchesToken(option: Element, token: string): boolean {
  const want = labelKey(token);
  const ids = [option.getAttribute("data-slug"), option.getAttribute("value")];
  const text = (option.textContent ?? "").trim();
  return ids.some((id) => id != null && id !== "" && labelKey(id) === want) || labelKey(text) === want;
}

function selectHas(control: Control, value: string): boolean {
  return Array.from(control.element.querySelectorAll("option")).some((option) => {
    const optionValue = option.getAttribute("value") ?? "";
    const text = (option.textContent ?? "").trim();
    return labelKey(optionValue) === labelKey(value) || labelKey(text) === labelKey(value);
  });
}

function action(partial: Omit<Action, "preview">): Action {
  return { ...partial, preview: previewLine(partial) };
}

function previewLine(partial: Omit<Action, "preview">): string {
  if (partial.kind === "hours") {
    const days = (partial.value as { days?: Record<string, string> }).days ?? {};
    return `${partial.label}: ${Object.entries(days).map(([day, slot]) => `${day.slice(0, 3)} ${slot}`).join(", ")}`;
  }
  if (partial.kind === "invites") {
    const emails = (partial.value as { emails?: string[] }).emails ?? [];
    return `Confirm: invite ${emails.join(", ")}`;
  }
  if (partial.phase === "commit" && partial.kind === "checkbox") return `Confirm: check ${partial.label}`;
  if (partial.phase === "commit" && partial.kind === "button") return `Confirm: ${partial.label}`;
  if (partial.kind === "lines") {
    const lines = (partial.value as { lines?: string[] }).lines ?? [];
    return `${partial.label}: ${clip(lines.join(" / "))}`;
  }
  if (partial.kind === "pricing") {
    const pricing = partial.value as { model?: string; tiers?: { name: string; price: number }[] };
    const tiers = pricing.tiers?.map((tier) => `${tier.name} $${tier.price}`).join(", ") ?? "";
    return `${partial.label}: ${pricing.model ?? ""} ${tiers}`.trim();
  }
  if (partial.kind === "features") {
    const features = partial.value as { sectionHeader?: string };
    return `${partial.label}: ${clip(features.sectionHeader ?? "")}`;
  }
  if (partial.kind === "faq") {
    const items = (partial.value as { items?: unknown[] }).items ?? [];
    return `${partial.label}: ${items.length} questions`;
  }
  if (Array.isArray(partial.value)) return `${partial.label}: ${clip(partial.value.join(", "))}`;
  if (typeof partial.value === "string") return `${partial.label}: ${clip(partial.value)}`;
  return partial.label;
}

interface PricingLabels {
  addTier: string;
  addFeature: string;
  tierName: string;
  price: string;
  originalPrice: string;
  recommended: string;
  feature: string;
  tooltip: string;
  value: string;
}

function pricingPayload(schema: PlatformSchema, value: unknown): Record<string, unknown> | null {
  const labels = objectRule<PricingLabels>(schema, "pricing");
  if (!labels || !value || typeof value !== "object") return null;
  const record = value as {
    model?: unknown;
    tiers?: { name: string; price: number; originalPrice?: number; recommended?: boolean }[];
    features?: { label: string; values: string[]; tooltip?: string }[];
  };
  if (typeof record.model !== "string" || !Array.isArray(record.tiers) || !Array.isArray(record.features)) return null;
  return {
    model: record.model,
    tiers: record.tiers,
    features: record.features,
    labels: { ...labels, codes: "Codes", licensing: "Licensing" },
  };
}

function featurePayload(schema: PlatformSchema, value: unknown): Record<string, unknown> | null {
  const labels = objectRule<{ add: string; header: string; title: string; bullets: string }>(schema, "features");
  if (!labels || !value || typeof value !== "object") return null;
  const record = value as { sectionHeader?: unknown; stories?: { title: string; bullets: string[] }[] };
  if (typeof record.sectionHeader !== "string" || !Array.isArray(record.stories)) return null;
  return { sectionHeader: record.sectionHeader, stories: record.stories, labels };
}

function faqPayload(schema: PlatformSchema, value: unknown): Record<string, unknown> | null {
  const labels = objectRule<{ add: string; question: string; answer: string }>(schema, "faq");
  if (!labels || !Array.isArray(value)) return null;
  const items = value.filter((item) => item && typeof item === "object") as { question: string; answer: string }[];
  if (items.length !== value.length) return null;
  return { items, labels };
}

function objectRule<T>(schema: PlatformSchema, key: string): T | null {
  const value = schema.rules?.[key];
  return value && typeof value === "object" ? (value as T) : null;
}
