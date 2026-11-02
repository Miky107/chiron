import { compsOf, DAY, effective, groupBy, isSuccess, ts, type Data } from "./evidence.js";

/** Expanding intervals; the first check comes a day after learning (Cepeda et al. 2008: gap grows with retention goal). */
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
export function reviewStep(revs: { outcome: "recalled" | "partial" | "forgot"; assistance: string }[]): number {
  let step = 0;
  for (const r of revs) {
    if (r.outcome === "forgot") step = 0;
    else if (r.outcome === "partial") step = Math.max(0, step - 1);
    else if (r.assistance === "none") step++;
  }
  return step;
}

/** Spaced-retrieval queue from real history only. Returns competencies, not questions. O(n log n). */
export function reviewQueue(d: Pick<Data, "activities" | "assessments" | "reviews">, now: Date, includeNotDue = false): DueItem[] {
  const byId = new Map(d.activities.map((a) => [a.id, a]));
  const grouped = groupBy(effective(d.assessments).filter(isSuccess), (a) => compsOf(byId.get(a.activity_id)));
  const revsBy = groupBy([...d.reviews].sort((a, b) => ts(a.performed_at) - ts(b.performed_at)), (r) => [r.competency]);
  const comps = new Set<string>([...grouped.keys(), ...revsBy.keys()]);
  const out: DueItem[] = [];
  for (const c of comps) {
    const good = grouped.get(c) ?? [];
    const revs = revsBy.get(c) ?? [];
    const step = reviewStep(revs);
    let last = -Infinity;
    for (const a of good) last = Math.max(last, ts(a.assessed_at));
    for (const r of revs) last = Math.max(last, ts(r.performed_at));
    const days = REVIEW_INTERVALS_DAYS[Math.min(step, REVIEW_INTERVALS_DAYS.length - 1)]!;
    const due = last + days * DAY;
    if (!includeNotDue && now.getTime() < due) continue;
    out.push({
      competency: c, due_at: new Date(due).toISOString(), overdue_days: Math.max(0, Math.floor((now.getTime() - due) / DAY)),
      review_step: step, last_evidence_at: new Date(last).toISOString(),
      reason: revs.length ? `review step ${step}; interval ${days}d` : `first retention check; interval ${days}d after successful work`,
    });
  }
  return out.sort((a, b) => b.overdue_days - a.overdue_days || a.competency.localeCompare(b.competency));
}
