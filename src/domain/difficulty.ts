import type { StudyData, Trial } from "./memory.js";
import { SCAFFOLDS, TRANSFER_DISTANCE, type Scaffold } from "./schema.js";

/**
 * Adaptive difficulty target (LEARNING_SCIENCE.md, "Difficulty"). Each competency has a target on a 0-4 scale that tracks
 * the learner's demonstrated level, so new items sit just above it. Items and activities have a difficulty on the same
 * scale: scaffold (worked_example 0, completion 1, full_problem 2) plus transfer distance (same 0, near 1, far 2).
 *
 * Parameters (project settings, all optional): difficulty_start (default 2), difficulty_rise_after (default 2) and
 * difficulty_fall_after (default 3). The rule, over first tries in time order:
 *  - a success is correct, unaided and in time; it counts toward a rise when the work was at or above the target;
 *  - rise_after consecutive such successes raise the target by one;
 *  - a failure counts toward a fall when the work was at or below the target, and fall_after consecutive failures lower it by one;
 *  - any other result (aided or slow but correct) interrupts both runs; work on the wrong side of the target is ignored;
 *  - every change resets the runs. A single miss never lowers the target.
 */
export const DIFFICULTY_DEFAULTS = { start: 2, rise_after: 2, fall_after: 3 } as const;
export const MAX_DIFFICULTY = 4;

export interface DifficultyParams { start: number; rise_after: number; fall_after: number }
export const paramsOf = (s?: StudyData["settings"]): DifficultyParams => ({
  start: s?.difficulty_start ?? DIFFICULTY_DEFAULTS.start, rise_after: s?.difficulty_rise_after ?? DIFFICULTY_DEFAULTS.rise_after, fall_after: s?.difficulty_fall_after ?? DIFFICULTY_DEFAULTS.fall_after,
});

/** Difficulty of an item or activity on the 0-4 scale. */
export const difficultyOf = (x: { scaffold?: Scaffold | undefined; transfer_distance?: "same" | "near" | "far" | undefined }): number =>
  SCAFFOLDS.indexOf(x.scaffold ?? "full_problem") + (x.transfer_distance && x.transfer_distance !== "same" ? TRANSFER_DISTANCE.indexOf(x.transfer_distance) + 1 : 0);

export interface DifficultyState {
  /** Where new items should sit now, 0-4. */
  target: number;
  /** Current run of qualifying successes toward a rise, and of failures toward a fall. */
  successes: number;
  failures: number;
  /** How many times the target has moved. */
  changes: number;
}

/** The target of every competency that has a first try, replayed from its trials. */
export function difficultyTargets(d: StudyData, trials: Trial[]): Map<string, DifficultyState> {
  const p = paramsOf(d.settings);
  const items = new Map((d.items ?? []).map((i) => [i.id, i]));
  const acts = new Map(d.activities.map((a) => [a.id, a]));
  const out = new Map<string, DifficultyState>();
  for (const t of trials) {
    if (!t.eligible) continue;
    const s = out.get(t.competency) ?? { target: p.start, successes: 0, failures: 0, changes: 0 };
    out.set(t.competency, s);
    const it = t.item_id ? items.get(t.item_id) : undefined;
    const act = t.activity_id ? acts.get(t.activity_id) : undefined;
    const src = it ?? act;
    const diff = src ? difficultyOf({ scaffold: src.scaffold, transfer_distance: src.transfer_distance }) : undefined;
    const success = t.correct && t.unaided && !t.slow;
    if (success && (diff === undefined || diff >= s.target)) { s.successes += 1; s.failures = 0; }
    else if (!t.correct && (diff === undefined || diff <= s.target)) { s.failures += 1; s.successes = 0; }
    else if (t.correct && !success) { s.successes = 0; s.failures = 0; }
    if (s.successes >= p.rise_after && s.target < MAX_DIFFICULTY) { s.target += 1; s.changes += 1; s.successes = 0; s.failures = 0; }
    else if (s.failures >= p.fall_after && s.target > 0) { s.target -= 1; s.changes += 1; s.successes = 0; s.failures = 0; }
  }
  return out;
}
