// LinkedIn and YouTube form support is deliberately limited to exact labelled text controls.
// These labels are candidate mappings, not a claim that a live signed-in UI has been verified.
import { isButtonControl, labelMatches, locate, type Page } from "../bind.ts";
import { buildPlan } from "../plan.ts";
import type { FieldSchema, FillPlan, PlatformSchema, PlanIssue } from "../types.ts";
import { issue, labelKey } from "../util.ts";
import { companyContent } from "./company-content.ts";

export type SocialScreen = "linkedin-create" | "linkedin-edit" | "linkedin-post" | "youtube-edit";

const reviewedScopes = new WeakMap<FillPlan, Element>();

const screens: Record<SocialScreen, { title: string; fields: FieldSchema[]; values: Record<string, string> }> = {
  "linkedin-create": {
    title: "LinkedIn Company Page creation",
    fields: [
      { id: "name", labels: ["Name", "Page name", "Company name"], path: "name", control: "text" },
      { id: "slug", labels: ["LinkedIn public URL", "Public URL"], path: "slug", control: "text" },
      { id: "website", labels: ["Website", "Website URL"], path: "website", control: "url" },
      { id: "tagline", labels: ["Tagline"], path: "tagline", control: "text" },
    ],
    values: { name: companyContent.linkedin.name, slug: companyContent.linkedin.publicSlugSuggestion, website: companyContent.linkedin.website, tagline: companyContent.linkedin.tagline },
  },
  "linkedin-edit": {
    title: "LinkedIn Company Page profile",
    fields: [
      { id: "name", labels: ["Name", "Page name", "Company name"], path: "name", control: "text" },
      { id: "website", labels: ["Website", "Website URL"], path: "website", control: "url" },
      { id: "tagline", labels: ["Tagline"], path: "tagline", control: "text" },
      { id: "about", labels: ["About", "Description"], path: "about", control: "textarea" },
    ],
    values: { name: companyContent.linkedin.name, website: companyContent.linkedin.website, tagline: companyContent.linkedin.tagline, about: companyContent.linkedin.about },
  },
  "linkedin-post": {
    title: "LinkedIn Company Page opening post",
    fields: [{ id: "post", labels: ["What do you want to talk about?", "Post text", "Post content"], path: "post", control: "textarea" }],
    values: { post: companyContent.linkedin.openingPost },
  },
  "youtube-edit": {
    title: "YouTube Studio channel profile",
    fields: [
      { id: "name", labels: ["Name", "Channel name"], path: "name", control: "text" },
      { id: "handle", labels: ["Handle"], path: "handle", control: "text" },
      { id: "description", labels: ["Description", "Channel description"], path: "description", control: "textarea" },
      { id: "email", labels: ["Contact email", "Email address"], path: "email", control: "email" },
    ],
    values: { name: companyContent.youtube.name, handle: companyContent.youtube.handleSuggestion, description: companyContent.youtube.description, email: companyContent.youtube.email },
  },
};

export function isSocialScreen(value: unknown): value is SocialScreen {
  return typeof value === "string" && Object.hasOwn(screens, value);
}

function allowedUrl(screen: SocialScreen, pageUrl: string): boolean {
  try {
    const url = new URL(pageUrl);
    if (url.protocol !== "https:") return false;
    if (screen === "youtube-edit") return url.hostname === "studio.youtube.com" && /^\/channel\/[^/]+\/editing(?:\/|$)/i.test(url.pathname);
    if (url.hostname !== "www.linkedin.com" && url.hostname !== "linkedin.com") return false;
    if (screen === "linkedin-create") return /^\/company\/setup\/new(?:\/|$)/i.test(url.pathname);
    return /^\/company\/[^/]+\/admin(?:\/|$)/i.test(url.pathname);
  } catch { return false; }
}

function visible(control: Element): boolean {
  if (control.closest("[hidden], [inert], [aria-hidden='true']")) return false;
  for (let node: Element | null = control; node; node = node.parentElement) {
    const view = node.ownerDocument.defaultView;
    if (!view) return false;
    const style = view.getComputedStyle(node);
    if (style.display === "none" || ["hidden", "collapse"].includes(style.visibility) || style.opacity === "0" || style.contentVisibility === "hidden") return false;
  }
  return true;
}

function identityShown(page: Page): boolean {
  const expected = labelKey(companyContent.linkedin.name);
  return Array.from(page.document.querySelectorAll("h1, h2, h3, [role='heading'], [aria-label]"))
    .filter(visible)
    .some((el) => labelKey(el.getAttribute("aria-label") ?? "") === expected || labelKey(el.textContent ?? "") === expected);
}

/** A company heading elsewhere on LinkedIn is not evidence of the post author's identity. */
function composerIdentityShown(field: Element): boolean {
  const scope = field.closest("form, [role='dialog']");
  if (!scope || !visible(scope)) return false;
  const expected = labelKey(companyContent.linkedin.name);
  return Array.from(scope.querySelectorAll("h1, h2, h3, [role='heading'], button, [role='button'], [aria-label]"))
    .some((el) => !el.matches("input, textarea, [contenteditable='true']") && visible(el) && labelKey(el.textContent ?? "") === expected);
}

/** Recheck the same origin, route, and visible company identity immediately before writes. */
export function socialContextValid(doc: Document, screen: SocialScreen, pageUrl: string, plan: FillPlan): boolean {
  if (!allowedUrl(screen, pageUrl)) return false;
  if (screen === "linkedin-post") {
    const post = plan.actions.find((action) => action.phase === "draft" && action.id === "post");
    const field = post && locate(doc, post.controlId);
    return Boolean(field && field.closest("form, [role='dialog']") === reviewedScopes.get(plan) && composerIdentityShown(field));
  }
  return screen === "linkedin-create" || identityShown({ document: doc } as Page);
}

function candidate(control: Page["controls"][number], field: FieldSchema): boolean {
  return labelMatches(control, field.labels, "exact") &&
    (control.tag === "INPUT" || control.tag === "TEXTAREA" || control.editable);
}

/** Creates a preview without entering values. A final action is planned only inside the same form. */
export function planSocialScreen(doc: Document, screen: SocialScreen, pageUrl: string): FillPlan {
  const definition = screens[screen];
  const schema: PlatformSchema = {
    id: screen, version: "experimental", title: definition.title,
    offer: { name: definition.title, priceUsd: 0, promise: "Preview company text before filling this screen." },
    sources: [], fields: definition.fields,
  };
  const plan = buildPlan({
    schema, document: doc, pack: definition.values, pageUrl,
    guard(page): PlanIssue[] {
      const errors: PlanIssue[] = [];
      if (!allowedUrl(screen, pageUrl)) errors.push(issue("error", "page", "wrong-screen", "Open the corresponding LinkedIn Company Page creation/admin screen or YouTube Studio channel editing screen, then plan again."));
      if (screen === "linkedin-post") {
        const posts = page.controls.filter((control) => candidate(control, definition.fields[0]!));
        if (posts.length !== 1 || !composerIdentityShown(posts[0]!.element)) errors.push(issue("error", "page", "identity", "The company name must be visibly shown inside the post composer. Open the company composer and plan again."));
      } else if (screen !== "linkedin-create" && !identityShown(page)) errors.push(issue("error", "page", "identity", "The company name is not visible as a heading or accessible label. Open the intended company Page or channel and plan again."));
      for (const field of definition.fields) {
        const found = page.controls.filter((control) => candidate(control, field));
        if (found.length > 1) errors.push(issue("error", field.id, "ambiguous", `More than one control is labelled ${field.labels[0]}; open one editor at a time.`));
        for (const control of found) {
          const el = control.element;
          const disallowedType = ["password", "search", "hidden", "file"].includes(control.type) || (control.type === "email" && field.id !== "email");
          if (!socialControlWritable(el) || control.disabled || control.role === "combobox" || disallowedType) {
            errors.push(issue("error", field.id, "unsafe-control", `${field.labels[0]} is hidden, disabled, read-only, or is not a supported plain text control.`));
          }
        }
      }
      return errors;
    },
    onUnmapped(control, draft) {
      if (control.required && !control.disabled && visible(control.element) && control.type !== "hidden") {
        const label = control.rawLabels[0] || "an unlabeled field";
        draft.notes.push(`Complete ${label} yourself if required. Page Push does not accept terms or choose account settings.`);
      }
    },
    after(draft) {
      // Company creation may require an authority attestation and other settings. The person
      // handles those and clicks Create; do not submit an unknown required field on any screen.
      if (screen === "linkedin-create" || draft.notes.some((note) => note.startsWith("Complete "))) return;
      const fields = draft.actions.filter((action) => action.phase === "draft");
      const first = fields[0] && doc.getElementById(fields[0].controlId);
      const scope = first?.closest("form, [role='dialog']");
      if (!scope || fields.some((action) => !scope.contains(doc.getElementById(action.controlId)))) return;
      const labels = screen === "linkedin-post" ? ["Post"] : screen === "youtube-edit" ? ["Publish"] : ["Save"];
      const buttons = draft.page.controls.filter((control) => isButtonControl(control) && scope.contains(control.element)
        && socialControlWritable(control.element) && labelMatches(control, labels, "exact"));
      if (buttons.length !== 1) return;
      const button = buttons[0]!;
      draft.actions.push({ id: "final-action", phase: "commit", kind: "button", label: button.rawLabels[0] ?? labels[0]!, controlId: button.id, value: true, preview: `Attempt final action: ${button.rawLabels[0] ?? labels[0]}` });
    },
  });
  const first = plan.actions.find((action) => action.phase === "draft");
  const scope = first && locate(doc, first.controlId)?.closest("form, [role='dialog']");
  if (scope) reviewedScopes.set(plan, scope);
  return plan;
}

/** Used again immediately before writing, so a newly hidden or locked field is never filled. */
export function socialControlWritable(el: Element): boolean {
  const type = (el.getAttribute("type") ?? "").toLowerCase();
  return el.isConnected && visible(el) && !el.closest("fieldset[disabled], [aria-disabled='true']") && !el.hasAttribute("disabled") &&
    !el.hasAttribute("readonly") && el.getAttribute("aria-readonly") !== "true" && el.getAttribute("role") !== "combobox" &&
    !["password", "search", "hidden", "file"].includes(type);
}

/** The reviewed final action must remain visible, unique, enabled, and in the reviewed form. */
export function socialFinalValid(doc: Document, plan: FillPlan): boolean {
  const final = plan.actions.find((action) => action.phase === "commit");
  if (!final) return true;
  const drafts = plan.actions.filter((action) => action.phase === "draft");
  const first = drafts[0] && locate(doc, drafts[0].controlId);
  const scope = first?.closest("form, [role='dialog']");
  const button = locate(doc, final.controlId);
  if (!scope || scope !== reviewedScopes.get(plan) || !button || !scope.contains(button) || !socialControlWritable(button) || drafts.some((action) => {
    const field = locate(doc, action.controlId);
    return !field || !scope.contains(field);
  })) return false;
  const named = Array.from(scope.querySelectorAll("button, [role='button']")).filter((candidate) => {
    const text = (candidate.textContent ?? "").trim() || candidate.getAttribute("aria-label") || "";
    return socialControlWritable(candidate) && labelKey(text) === labelKey(final.label);
  });
  return named.length === 1 && named[0] === button;
}
