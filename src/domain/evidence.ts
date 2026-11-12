import { levelCap, levelIndex } from "./rules.js";
import type { Activity, Assessment, Attempt, Competency, Level, Review } from "./schema.js";

export const DAY = 86_400_000;
export const ts = (s: string): number => Date.parse(s);

/** Everything the read models need. Competencies may be empty when the project defines none. */
export interface Data {
  activities: Activity[];
  attempts: Attempt[];
  assessments: Assessment[];
  reviews: Review[];
  competencies: Record<string, Competency>;
}

/** When a review happened: never later than when it was recorded, so a future-dated review cannot fake a delay. */
export const reviewTime = (r: Pick<Review, "performed_at" | "created_at">): number => Math.min(ts(r.performed_at), ts(r.created_at));

/** Competencies an activity covers. Uncategorized work has none: it never counts toward a made-up "general". */
export const compsOf = (a: Activity | undefined): string[] => a?.competencies ?? [];

export const isSuccess = (a: Assessment): boolean => a.outcome === "meets" || a.outcome === "partially_meets";

/** Assessments still in force (a revision replaces what it supersedes), oldest first. O(n log n). */
export function effective(assessments: Assessment[]): Assessment[] {
  const replaced = new Set<string>();
  for (const a of assessments) if (a.supersedes) replaced.add(a.supersedes);
  return assessments.filter((a) => !replaced.has(a.id)).sort((x, y) => ts(x.assessed_at) - ts(y.assessed_at));
}

/** One pass: items per key, preserving input order. */
export function groupBy<T>(xs: T[], keys: (x: T) => string[]): Map<string, T[]> {
  const g = new Map<string, T[]>();
  for (const x of xs) for (const k of keys(x)) { const l = g.get(k); if (l) l.push(x); else g.set(k, [x]); }
  return g;
}

/**
 * Level evidenced by one assessment, bounded by both the help received and the scaffold of the task.
 * A partial success never evidences more than guided application.
 */
export function evidencedLevel(a: Assessment, act: Activity | undefined): Level | undefined {
  if (!isSuccess(a) || !a.level_demonstrated) return undefined;
  let lvl: Level = a.level_demonstrated;
  if (a.outcome === "partially_meets" && levelIndex(lvl) > levelIndex("guided_application")) lvl = "guided_application";
  const cap = levelCap(a.assistance, act?.scaffold ?? "full_problem");
  return levelIndex(lvl) > levelIndex(cap) ? cap : lvl;
}

/** Confidence at or above this percentage counts as high (a confident error is worth a follow-up). */
export const HIGH_CONFIDENCE = 75;
export const LOW_CONFIDENCE = 40;

export interface Calibration {
  /** Assessed attempts where the learner rated their confidence before feedback. */
  rated: number;
  /** High confidence, but the work did not fully meet the goal. */
  overconfident: number;
  /** Low confidence, but the work met the goal. */
  underconfident: number;
  /** High confidence and the work did not meet the goal: the errors most worth correcting (hypercorrection). */
  high_confidence_errors: number;
  /** Attempts with a predicted outcome, and how many predictions matched the assessment. */
  predictions: number;
  predictions_matched: number;
}

/**
 * Compare the learner's confidence (given before feedback) with results: the latest conclusive assessment of each
 * attempt, and each review. Linear in the records given.
 */
export function calibration(assessments: Assessment[], attemptsById: Map<string, Attempt>, reviews: Review[] = []): Calibration {
  const latest = new Map<string, Assessment>();
  for (const a of assessments) if (a.outcome !== "inconclusive") for (const id of a.attempt_ids) latest.set(id, a);
  const c: Calibration = { rated: 0, overconfident: 0, underconfident: 0, high_confidence_errors: 0, predictions: 0, predictions_matched: 0 };
  const rate = (pct: number | undefined, met: boolean, failed: boolean) => {
    if (pct === undefined) return;
    c.rated++;
    if (pct >= HIGH_CONFIDENCE && !met) c.overconfident++;
    if (pct <= LOW_CONFIDENCE && met) c.underconfident++;
    if (pct >= HIGH_CONFIDENCE && failed) c.high_confidence_errors++;
  };
  for (const [id, a] of latest) {
    const s = attemptsById.get(id)?.self_assessment;
    if (!s) continue;
    const outcome = a.outcome;
    // A confident error is a failed answer or a specific misconception, even inside partly correct work.
    rate(s.confidence_pct, outcome === "meets", outcome === "does_not_meet" || a.misconceptions.length > 0);
    if (s.predicted_outcome) { c.predictions++; if (s.predicted_outcome === outcome) c.predictions_matched++; }
  }
  for (const r of reviews) rate(r.confidence_pct, r.outcome === "recalled", r.outcome === "forgot");
  return c;
}
