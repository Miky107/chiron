import { ChironError } from "../core/errors.js";
import { DAY, HIGH_CONFIDENCE } from "./evidence.js";
import type { MemoryState, Trial } from "./memory.js";

/** Below this many rated first tries a Brier score is noise; counts are shown instead (§11.2). */
export const MIN_RATED = 10;
const BINS = [[0, 20], [20, 40], [40, 60], [60, 80], [80, 100]] as const;
/** Follow-ups to a confident error (§11.1): soon, then later on a different variant. */
export const FOLLOWUP_SOON_DAYS = 2;
export const FOLLOWUP_LATER_DAYS = 7;
const WINDOW_DAYS = 28;

export interface CalibrationBin { bin: string; n: number; mean_confidence: number | null; accuracy: number | null }
export interface CalibrationReport {
  n: number;
  /** Mean squared gap between confidence and outcome (0 is perfect, 0.25 is always saying 50%). Null under 10 rated tries. */
  brier: number | null;
  /** Mean confidence minus accuracy, in points: positive means overconfident. Null under 10 rated tries. */
  overconfidence: number | null;
  curve: CalibrationBin[];
  high_confidence_errors: { total: number; corrected_on_followup: number };
  trend: { window: "4w"; brier_then: number | null; brier_now: number | null };
  scope: string;
  note: string;
}

const round = (x: number, p = 3) => Math.round(x * 10 ** p) / 10 ** p;
const brierOf = (ts: Trial[]) => (ts.length < MIN_RATED ? null : round(ts.reduce((s, t) => s + (t.confidence! / 100 - (t.correct ? 1 : 0)) ** 2, 0) / ts.length));
/** Rated first tries: the learner gave a confidence before seeing the result. */
export const rated = (trials: Trial[]): Trial[] => trials.filter((t) => t.counted && t.confidence !== undefined && t.unit === t.competency);
export const isConfidentError = (t: Trial): boolean => t.confidence !== undefined && t.confidence >= HIGH_CONFIDENCE && !t.correct;

/** Calibration metrics over counted first tries (§11.2). Call after memoryStates has marked `counted`. */
export function calibrationReport(trials: Trial[], now: Date, scope = "all"): CalibrationReport {
  const all = rated(scope === "all" ? trials : trials.filter((t) => t.competency === scope));
  const n = all.length;
  const brier = brierOf(all);
  const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  const conf = mean(all.map((t) => t.confidence!));
  const acc = mean(all.map((t) => (t.correct ? 100 : 0)));
  const curve = BINS.map(([lo, hi], i) => {
    const xs = all.filter((t) => t.confidence! >= lo && (t.confidence! < hi || (i === BINS.length - 1 && t.confidence! <= hi)));
    const mc = mean(xs.map((t) => t.confidence!));
    const ac = mean(xs.map((t) => (t.correct ? 1 : 0)));
    return { bin: `${lo}-${hi}`, n: xs.length, mean_confidence: mc === null ? null : round(mc, 1), accuracy: ac === null ? null : round(ac, 2) };
  });
  const errors = all.filter(isConfidentError);
  const corrected = errors.filter((e) => trials.some((t) => t.unit === e.unit && t.t >= e.t + DAY && t.correct)).length;
  const cut = now.getTime() - WINDOW_DAYS * DAY;
  const note = n < MIN_RATED
    ? `${n} rated tries so far; calibration needs at least ${MIN_RATED} before a score means anything.`
    : "Brier: 0 is perfect, 0.25 matches always answering 50%. Positive overconfidence means confidence ran ahead of results.";
  return {
    n, brier, overconfidence: n < MIN_RATED || conf === null || acc === null ? null : round(conf - acc, 1), curve,
    high_confidence_errors: { total: errors.length, corrected_on_followup: corrected },
    trend: { window: "4w", brier_then: brierOf(all.filter((t) => t.t >= cut - WINDOW_DAYS * DAY && t.t < cut)), brier_now: brierOf(all.filter((t) => t.t >= cut)) },
    scope, note,
  };
}

export interface Followup { unit: string; competency: string; error_id: string; due_at: string; step: "soon" | "later"; different_variant: boolean; reason: string }

/**
 * Pending hypercorrection follow-ups (§11.1). A confident error gets a retest after 2 days (or at the FSRS due date if
 * sooner) and another about a week later on a different variant. A step is done once any later trial covers it.
 */
export function pendingFollowups(trials: Trial[], states: Map<string, MemoryState>): Followup[] {
  const out: Followup[] = [];
  for (const e of trials) {
    if (!e.counted || !isConfidentError(e)) continue;
    const later = trials.filter((t) => t.unit === e.unit && t.t > e.t + DAY / 2);
    const due = states.get(e.unit)?.due_at;
    const soon = Math.min(e.t + FOLLOWUP_SOON_DAYS * DAY, due ? Date.parse(due) : Infinity);
    const conf = `${e.confidence}%`;
    if (!later.length)
      out.push({ unit: e.unit, competency: e.competency, error_id: e.id, due_at: new Date(soon).toISOString(), step: "soon", different_variant: false, reason: `confident error (${conf}) on ${e.competency}: retest soon` });
    else if (!later.some((t) => t.t >= e.t + (FOLLOWUP_LATER_DAYS - 2) * DAY && (!e.item_id || t.item_id !== e.item_id)))
      out.push({ unit: e.unit, competency: e.competency, error_id: e.id, due_at: new Date(e.t + FOLLOWUP_LATER_DAYS * DAY).toISOString(), step: "later", different_variant: true, reason: `confident error (${conf}) on ${e.competency}: check it held, on a different variant` });
  }
  return out;
}

/**
 * A confident failure must name what went wrong (§11.1): a misconception tag, or a reason there was none.
 * Throws MISCONCEPTION_REQUIRED otherwise.
 */
export function requireMisconception(confidence: number | undefined, failed: boolean, tagged: boolean, reason: string | undefined): void {
  if (!failed || confidence === undefined || confidence < HIGH_CONFIDENCE || tagged || reason) return;
  throw new ChironError(
    "MISCONCEPTION_REQUIRED",
    `the learner was ${confidence}% confident and failed: name the misconception`,
    "Pass a misconception tag (what they believed), or no_misconception_reason (for example a slip or misread prompt). Confident errors are the most worth correcting.",
  );
}
