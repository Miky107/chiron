import { normalizeUnit, parseNumber } from "./numeric.js";
import { ts } from "./evidence.js";
import { worstAssistance } from "./rules.js";
import type { Assistance, Hint, Item } from "./schema.js";

/** Hint ladder (§8): 0 restate the goal · 1 point to the idea · 2 strategy · 3 partial step · 4 bottom-out. */
export const RUNG_NAMES = ["restate_goal", "point_to_idea", "strategy", "partial_step", "bottom_out"] as const;
/** Below this share of producing time a session is passive-dominant (§8.5). */
export const PASSIVE_SHARE = 0.3;

export interface HintScope {
  session_id?: string | undefined;
  activity_id?: string | undefined;
  item_id?: string | undefined;
  /** Only hints given after this instant (the previous attempt or review on the same target). */
  since?: string | undefined;
  /** Only hints given at or before this instant (the submission). */
  until?: string | undefined;
}

/** Hints that bound the next attempt or review: same session, same activity or item, since the previous submission. */
export function hintsFor(hints: Hint[], scope: HintScope): Hint[] {
  const since = scope.since ? ts(scope.since) : -Infinity;
  const until = scope.until ? ts(scope.until) : Infinity;
  return hints.filter((h) => {
    if ((h.session_id ?? undefined) !== (scope.session_id ?? undefined)) return false;
    const target = (scope.activity_id && h.activity_id === scope.activity_id) || (scope.item_id && h.item_id === scope.item_id);
    if (!target) return false;
    const t = ts(h.given_at);
    return t > since && t <= until;
  });
}

/** Assistance implied by a hint rung: 4 means the answer was given, 1-3 at least a hint, 0 none. */
export const assistanceForRung = (rung: number): Assistance => (rung >= 4 ? "generated" : rung >= 1 ? "hint" : "none");

export interface DerivedAssistance {
  level: Assistance;
  rung: number;
  /** The server raised the declared label or rung from the recorded hints. */
  derived_from_hints: boolean;
  warnings: string[];
}

/**
 * Reconcile what the agent declared with the hints the server saw (§8.3): the rung is the higher of the two, and the
 * assistance label is at least what that rung implies. A bottom-out flag counts as rung 4. Never lowers a declaration.
 */
export function deriveAssistance(declared: Assistance, declaredRung: number, hints: Hint[], bottomOut = false): DerivedAssistance {
  const seen = Math.max(0, ...hints.map((h) => h.rung));
  const rung = Math.max(declaredRung, seen, bottomOut ? 4 : 0);
  const level = worstAssistance([declared, assistanceForRung(rung)]);
  const warnings: string[] = [];
  if (seen > declaredRung && !bottomOut) warnings.push(`hint rung raised from ${declaredRung} to ${seen} by ${hints.length} recorded hint(s)`);
  if (level !== declared) warnings.push(`assistance raised from "${declared}" to "${level}" because rung ${rung} was given`);
  return { level, rung, derived_from_hints: level !== declared || rung !== declaredRung, warnings };
}

// ───────── deterministic item checks (§8.4) ─────────
export interface CheckResult {
  verdict?: "correct" | "incorrect";
  /** Order items: the positions (0-based) that are out of place, or distractors that were used. */
  wrong_positions?: number[];
  /** The item needs judgment (rubric or tests): the agent sees the key and grades. */
  agent_only?: boolean;
  /** Numeric items with a unit: the response named a different unit, or none (the value alone is still graded). */
  unit_mismatch?: boolean;
  unit_missing?: boolean;
}

const normalize = (s: string, how: "none" | "trim" | "casefold" | "whitespace"): string => {
  if (how === "none") return s;
  const t = s.trim();
  if (how === "trim") return t;
  if (how === "casefold") return t.toLowerCase();
  return t.replace(/\s+/g, " ").toLowerCase();
};

/** Grade a response against an item's key without revealing it. `response` for exact/numeric/choice, `order` for order items. */
export function checkItem(item: Pick<Item, "check">, response?: string, order?: number[]): CheckResult {
  const c = item.check;
  if (!c || c.mode === "rubric" || c.mode === "tests") return { agent_only: true };
  const verdict = (ok: boolean): CheckResult => ({ verdict: ok ? "correct" : "incorrect" });
  switch (c.mode) {
    case "exact":
      return verdict(response !== undefined && normalize(response, c.normalize) === normalize(c.answer, c.normalize));
    case "numeric": {
      const x = response === undefined ? undefined : parseNumber(response);
      if (!x) return verdict(false);
      const want = c.unit ? normalizeUnit(c.unit) : "";
      if (want && x.unit && x.unit !== want) return { verdict: "incorrect", unit_mismatch: true };
      return { ...verdict(Math.abs(x.value - c.answer) <= c.tolerance), ...(want && !x.unit ? { unit_missing: true } : {}) };
    }
    case "choice": {
      const picked = new Set((response ?? "").split(",").map((s) => s.trim()).filter(Boolean).map(Number));
      const want = new Set(c.correct);
      return verdict(picked.size === want.size && [...want].every((k) => picked.has(k)));
    }
    case "order": {
      // Indices refer to lines followed by distractors; the key is lines in their given order.
      const got = order ?? [];
      const wrong: number[] = [];
      for (let i = 0; i < Math.max(got.length, c.lines.length); i++) if (got[i] !== i) wrong.push(i);
      return { verdict: wrong.length ? "incorrect" : "correct", wrong_positions: wrong };
    }
  }
}

/** The answer key shown on reveal; rubric items show their key ideas and reference. */
export function revealKey(item: Pick<Item, "check">): unknown {
  const c = item.check;
  if (!c) return undefined;
  switch (c.mode) {
    case "exact": case "numeric": return c.answer;
    case "choice": return c.correct.map((k) => c.options[k]);
    case "order": return c.lines;
    case "rubric": return { key_ideas: c.key_ideas, ...(c.reference ? { reference: c.reference } : {}) };
    case "tests": return { lab_id: c.lab_id };
  }
}
