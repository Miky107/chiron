import { DAY } from "./evidence.js";
import { activeGoals, bandTarget, wilsonLow, type MemoryState, type StudyData, type Trial } from "./memory.js";
import { ratio, statesAt, type Ratio } from "./timeline.js";

// Is the learner actually learning? (LEARNING_SCIENCE.md §3, §15.) Outcomes come from the learner's own trials only:
// first tries a day or more after the last one, compared with the recall the model predicted for them and with the
// retention target. Small samples stay small: under 20 first tries there is no verdict, under 50 no calibration.

export const VERDICT_MIN_N = 20;
export const CALIBRATION_MIN_N = 50;
export const CALIBRATION_DAYS = 28;
const MARGIN = 0.05;

export type Verdict = "on_target" | "below" | "above" | "too_few";
/** `below`/`above` only when the Wilson bound (z = 1) of the observed rate clears the target by more than 0.05. */
export function retentionVerdict(k: number, n: number, target: number): Verdict {
  if (n < VERDICT_MIN_N) return "too_few";
  if (wilsonLow(k, n) > target + MARGIN) return "above";
  if (1 - wilsonLow(n - k, n) < target - MARGIN) return "below";
  return "on_target";
}

const r2 = (x: number) => Math.round(x * 100) / 100;
const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;
/** Trials with a prediction, in (from, to]. */
const predicted = (trials: Trial[], from: number, to: number) => trials.filter((t) => t.r_pred !== undefined && t.t > from && t.t <= to);

export interface CalibrationBin { bin: string; n: number; predicted: number; observed: number }
export interface Calibration { rmse_bins: number; bins: CalibrationBin[] }
/**
 * Predicted against observed recall over the 28 days up to `to`, in bins of 0.1 (§3; the FSRS benchmark's RMSE(bins),
 * weighted by bin size). Null under 50 trials with a prediction: one learner's week is noise.
 */
export function calibration(trials: Trial[], to: number): Calibration | null {
  const set = predicted(trials, to - CALIBRATION_DAYS * DAY, to);
  if (set.length < CALIBRATION_MIN_N) return null;
  const byBin = new Map<number, Trial[]>();
  for (const t of set) { const b = Math.min(9, Math.floor(t.r_pred! * 10)); byBin.set(b, [...(byBin.get(b) ?? []), t]); }
  let sq = 0;
  const bins = [...byBin].sort(([a], [b]) => a - b).map(([b, ts]) => {
    const p = mean(ts.map((t) => t.r_pred!)), o = ts.filter((t) => t.correct).length / ts.length;
    sq += ts.length * (p - o) ** 2;
    return { bin: `${(b / 10).toFixed(1)}-${((b + 1) / 10).toFixed(1)}`, n: ts.length, predicted: r2(p), observed: r2(o) };
  });
  return { rmse_bins: Math.round(Math.sqrt(sq / set.length) * 1000) / 1000, bins };
}

export interface Retention { observed: Ratio; predicted: number | null; target: number; verdict: Verdict; calibration_4w: Calibration | null }
/**
 * First tries a day or more after the last one in (from, to], against the retention target of their units' goals
 * (the highest active goal's target, or 0.9, when there are none in the window).
 */
export function retention(d: StudyData, trials: Trial[], states: Map<string, MemoryState>, from: number, to: number): Retention {
  const set = predicted(trials, from, to);
  const k = set.filter((t) => t.correct).length;
  const targets = set.map((t) => states.get(t.unit)?.desired_retention).filter((x): x is number => x !== undefined);
  const target = r2(targets.length ? mean(targets) : bandTarget(activeGoals(d.goals)));
  return {
    observed: ratio(k, set.length),
    predicted: set.length ? r2(mean(set.map((t) => t.r_pred!))) : null,
    target, verdict: retentionVerdict(k, set.length, target), calibration_4w: calibration(trials, to),
  };
}

export interface Transfer { all: Ratio; near: Ratio; far: Ratio; probes: Ratio }
/**
 * Tries on near or far items, and reviews flagged as transfer probes, in (from, to] (§11). Each try counts once
 * (an item with its own schedule also feeds its competency). Every rate carries its denominator; under 5 it is a count.
 */
export function transfer(trials: Trial[], from: number, to: number): Transfer {
  const seen = new Set<string>();
  const tries = trials.filter((t) => t.transfer && t.t > from && t.t <= to && !seen.has(t.id) && !!seen.add(t.id));
  const of = (keep: (t: Trial) => boolean) => { const xs = tries.filter(keep); return ratio(xs.filter((t) => t.correct).length, xs.length); };
  return { all: of(() => true), near: of((t) => t.transfer!.distance === "near"), far: of((t) => t.transfer!.distance === "far"), probes: of((t) => t.transfer!.probe) };
}

export interface Leeches { open: { competency: string; since: string; lapses: number }[]; new: string[]; cleared: string[] }
/** Units that keep slipping (successive relearning, LEARNING_SCIENCE.md §3; design §9.5): open at `to`, and those that became or stopped being one in (from, to]. */
export function leeches(d: StudyData, trials: Trial[], states: Map<string, MemoryState>, from: number, to: number): Leeches {
  const at = (m: Map<string, MemoryState>) => new Set([...m.values()].filter((s) => s.leech_since).map((s) => s.unit));
  const before = at(statesAt(d, trials, from)), after = at(statesAt(d, trials, to));
  const open = [...states.values()].filter((s) => s.leech_since).sort((a, b) => a.unit.localeCompare(b.unit));
  return {
    open: open.map((s) => ({ competency: s.competency, ...(s.kind === "item" ? { item: s.unit } : {}), since: s.leech_since!, lapses: s.lapses })),
    new: [...after].filter((u) => !before.has(u)).sort(),
    cleared: [...before].filter((u) => !after.has(u)).sort(),
  };
}
