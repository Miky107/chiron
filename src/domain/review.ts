import { compsOf, DAY, effective, reviewTime, ts, type Data } from "./evidence.js";

/**
 * v1 review scheduler, deprecated. Kept only for v1 records and `store.getReviewQueue` (the `chiron_review_queue` tool was removed in 0.4.0); new scheduling
 * uses FSRS memory states in `memory.ts` (`memoryStates`, `trialsOf`) and the planner (LEARNING_SCIENCE.md §3).
 * Nothing new should import this module.
 */

/**
 * Expanding intervals; the first check comes a day after learning (Cepeda et al. 2008: gap grows with retention goal).
 * @deprecated v1 ladder; FSRS stability in `memory.ts` sets intervals now.
 */
export const REVIEW_INTERVALS_DAYS = [1, 3, 7, 14, 30, 60, 120];

export interface DueItem {
  competency: string;
  due_at: string;
  overdue_days: number;
  /** Position on the interval ladder: unassisted recalls advance it, partial recall steps back, forgetting resets. */
  review_step: number;
  last_evidence_at: string;
  reason: string;
}

/**
 * Interval step from review history (successive relearning: Rawson & Dunlosky).
 * Unassisted recall advances; assisted recall holds; partial steps back one; forgetting restarts.
 */
export function reviewStep(revs: { outcome: Event["outcome"]; assistance: string }[]): number {
  let step = 0;
  for (const r of revs) {
    if (r.outcome === "learned") continue;
    if (r.outcome === "forgot") step = 0;
    else if (r.outcome === "partial") step = Math.max(0, step - 1);
    else if (r.assistance === "none") step++;
  }
  return step;
}

interface Event { t: number; outcome: "recalled" | "partial" | "forgot" | "learned"; assistance: string }

/**
 * Spaced-retrieval queue from real history only. Returns competencies, not questions. O(n log n).
 * A competency enters the queue after its first fully met assessment. Reviews move it along the ladder,
 * and a later failed assessment counts as forgetting.
 * @deprecated serves only `store.getReviewQueue` (v1 records); use the planner (`chiron_plan`) and `memoryStates`.
 */
export function reviewQueue(d: Pick<Data, "activities" | "assessments" | "reviews">, now: Date, includeNotDue = false): DueItem[] {
  const byId = new Map(d.activities.map((a) => [a.id, a]));
  const events = new Map<string, Event[]>();
  const add = (c: string, e: Event) => { const l = events.get(c); if (l) l.push(e); else events.set(c, [e]); };
  for (const a of effective(d.assessments)) {
    // Successive relearning starts once the work is fully correct; partly met work is not yet learned.
    const kind = a.outcome === "meets" && a.assistance !== "generated" ? "learned" : a.outcome === "does_not_meet" ? "forgot" : undefined;
    if (kind) for (const c of compsOf(byId.get(a.activity_id))) add(c, { t: ts(a.assessed_at), outcome: kind, assistance: a.assistance });
  }
  for (const r of d.reviews) add(r.competency, { t: reviewTime(r), outcome: r.outcome, assistance: r.assistance });
  const out: DueItem[] = [];
  for (const [c, raw] of events) {
    const evs = raw.sort((x, y) => x.t - y.t);
    const firstLearned = evs.findIndex((e) => e.outcome === "learned");
    if (firstLearned < 0) continue; // nothing learned yet: a diagnostic or practice comes before review
    const hist = evs.slice(firstLearned);
    const step = reviewStep(hist);
    const last = hist[hist.length - 1]!.t;
    const days = REVIEW_INTERVALS_DAYS[Math.min(step, REVIEW_INTERVALS_DAYS.length - 1)]!;
    const due = last + days * DAY;
    if (!includeNotDue && now.getTime() < due) continue;
    const reviewed = hist.some((e) => e.outcome !== "learned");
    out.push({
      competency: c, due_at: new Date(due).toISOString(), overdue_days: Math.max(0, Math.floor((now.getTime() - due) / DAY)),
      review_step: step, last_evidence_at: new Date(last).toISOString(),
      reason: reviewed ? `review step ${step}; interval ${days}d` : `first retention check; interval ${days}d after successful work`,
    });
  }
  return out.sort((a, b) => b.overdue_days - a.overdue_days || a.competency.localeCompare(b.competency));
}
