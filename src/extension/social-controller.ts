import { captchaCleared, locate } from "../bind.ts";
import { approve, executeCommit, executeDraft } from "../execute.ts";
import { planInstanceId, planTargetValid } from "../plan.ts";
import { sha256 } from "../util.ts";
import type { FillPlan } from "../types.ts";
import { isSocialScreen, planSocialScreen, socialContextValid, socialControlWritable, socialFinalValid, type SocialScreen } from "./social-fields.ts";

export type SocialRequest = { type: "pagepush-social:plan"; screen: SocialScreen } | { type: "pagepush-social:apply"; planHash: string };
export type SocialReply =
  | { ok: true; url: string; plan?: FillPlan; previous?: Record<string, string>; applied?: string[]; unconfirmed?: string[]; finalAttempted?: string }
  | { ok: false; url: string; code: string; message: string };

export function isSocialRequest(value: unknown): value is SocialRequest {
  if (!value || typeof value !== "object") return false;
  const req = value as Record<string, unknown>;
  return (req.type === "pagepush-social:plan" && isSocialScreen(req.screen)) ||
    (req.type === "pagepush-social:apply" && typeof req.planHash === "string");
}

function currentValue(el: Element): string {
  return el.getAttribute("contenteditable") === "true" ? (el.textContent ?? "") : String((el as HTMLInputElement).value ?? "");
}

export function createSocialController(deps: { document: Document; location: { href: string }; settleMs?: number }): {
  handle(request: SocialRequest): Promise<SocialReply>; dispose(): void;
} {
  let active: { plan: FillPlan; previous: Record<string, string>; screen: SocialScreen } | null = null;
  let working = false, disposed = false;
  async function handle(request: SocialRequest): Promise<SocialReply> {
    const url = deps.location.href;
    if (disposed || working) return { ok: false, url, code: "busy", message: "Wait for the current operation to finish and plan again." };
    if (request.type === "pagepush-social:plan") {
      active = null;
      const plan = planSocialScreen(deps.document, request.screen, url);
      plan.planHash = sha256({ contentHash: plan.planHash, instance: planInstanceId(plan) });
      const previous: Record<string, string> = {};
      for (const action of plan.actions) {
        if (action.phase !== "draft") continue;
        const el = locate(deps.document, action.controlId);
        if (el) previous[action.id] = currentValue(el);
      }
      active = { plan, previous, screen: request.screen };
      return { ok: true, url, plan, previous };
    }
    const review = active;
    if (!review || request.planHash !== review.plan.planHash) return { ok: false, url, code: "no-plan", message: "This review is no longer current. Plan the screen again." };
    active = null; // Consume approval before any site mutation, including an uncertain or partial write.
    const plan = review.plan;
    if (plan.pageUrl !== url || !planTargetValid(deps.document, plan) || !socialContextValid(deps.document, review.screen, url, plan) || !socialFinalValid(deps.document, plan)) return { ok: false, url, code: "context", message: "The page, account identity, or final control changed. Plan the screen again." };
    if (plan.errors.length || plan.gates.length || !plan.actions.length || !captchaCleared(deps.document)) return { ok: false, url, code: "blocked", message: "The review is blocked or has no supported fields. Resolve the listed issues and plan again." };
    for (const action of plan.actions) {
      if (action.phase !== "draft") continue;
      const el = locate(deps.document, action.controlId);
      if (!el || !planTargetValid(deps.document, plan, action) || !socialControlWritable(el) || currentValue(el) !== review.previous[action.id]) {
        return { ok: false, url, code: "stale", message: "A reviewed field changed, was replaced, or became unavailable. Plan again." };
      }
    }
    working = true;
    try {
      const isCurrent = (): boolean => !disposed && socialContextValid(deps.document, review.screen, deps.location.href, plan) && socialFinalValid(deps.document, plan) && captchaCleared(deps.document) && !deps.document.querySelector("input[type='password']") && plan.actions.filter((action) => action.phase === "draft").every((action) => {
        const el = locate(deps.document, action.controlId);
        if (!el || !socialControlWritable(el)) return false;
        const current = currentValue(el);
        return current === review.previous[action.id] || current === action.value;
      });
      const options = { settleMs: deps.settleMs, currentUrl: () => deps.location.href, isCurrent };
      const result = await executeDraft(deps.document, plan, options);
      if (result.unconfirmed.length) return { ok: true, url: deps.location.href, applied: result.applied, unconfirmed: result.unconfirmed };
      const final = plan.actions.find((action) => action.phase === "commit");
      if (final) await executeCommit(deps.document, plan, approve(plan), options);
      return { ok: true, url: deps.location.href, applied: result.applied, unconfirmed: [], finalAttempted: final?.label };
    } catch {
      return { ok: false, url: deps.location.href, code: "uncertain", message: "Some fields may have changed. Inspect the page before retrying." };
    } finally { working = false; }
  }
  return { handle, dispose() { disposed = true; active = null; } };
}
