import { LEVEL_CAP, levelIndex } from "./rules.js";
import { LEVELS, type Activity, type Assessment, type Level, type Review } from "./schema.js";

export const REVIEW_INTERVALS_DAYS = [1, 3, 7, 14, 30, 60, 120];
const DAY = 86_400_000;
const ts = (s: string) => Date.parse(s);

export interface CompetencyProgress {
  competency: string;
  level_reached: Level | "none";
  evidence_count: number;
  independence_confirmed: boolean;
  basis: string;
  last_evidence_at?: string;
  recurring_misconceptions: string[];
  unresolved_misconceptions: string[];
  uncertainty: string[];
  suggested_next: string;
}

interface Data { activities: Activity[]; assessments: Assessment[]; reviews: Review[] }

function compsOf(a: Activity | undefined): string[] {
  return a && a.competencies.length ? a.competencies : ["general"];
}

/** Level evidenced by one assessment, already bounded by the assistance it was done with. */
function evidencedLevel(a: Assessment): Level | undefined {
  if (a.outcome === "does_not_meet" || a.outcome === "inconclusive" || !a.level_demonstrated) return undefined;
  const lvl = a.outcome === "partially_meets" && levelIndex(a.level_demonstrated) > levelIndex("guided_application") ? "guided_application" : a.level_demonstrated;
  const cap = LEVEL_CAP[a.assistance];
  return levelIndex(lvl) > levelIndex(cap) ? cap : lvl;
}

/** One pass: assessments per competency, oldest first. */
function groupAssessments(d: Data, byId: Map<string, Activity>): Map<string, Assessment[]> {
  const g = new Map<string, Assessment[]>();
  for (const a of [...d.assessments].sort((x, y) => ts(x.assessed_at) - ts(y.assessed_at))) {
    for (const c of compsOf(byId.get(a.activity_id))) { const l = g.get(c); if (l) l.push(a); else g.set(c, [a]); }
  }
  return g;
}

export function progress(d: Data, filter?: string): CompetencyProgress[] {
  const byId = new Map(d.activities.map((a) => [a.id, a]));
  const grouped = groupAssessments(d, byId);
  const comps = new Set<string>();
  for (const a of d.activities) compsOf(a).forEach((c) => comps.add(c));
  for (const r of d.reviews) comps.add(r.competency);
  const out: CompetencyProgress[] = [];
  for (const c of [...comps].sort()) {
    if (filter && c !== filter) continue;
    const as = grouped.get(c) ?? [];
    let best: Level | "none" = "none";
    for (const a of as) {
      const l = evidencedLevel(a);
      if (l && (best === "none" || levelIndex(l) > levelIndex(best))) best = l;
    }
    const independence = as.some((a) => a.outcome === "meets" && a.assistance === "none" && byId.get(a.activity_id)?.role === "transfer");
    const counts = new Map<string, number>();
    const open = new Set<string>();
    for (const a of as) {
      if (a.outcome === "meets") { const here = new Set(a.misconceptions.map((m) => m.tag)); for (const t of open) if (!here.has(t)) open.delete(t); }
      for (const m of a.misconceptions) { counts.set(m.tag, (counts.get(m.tag) ?? 0) + 1); open.add(m.tag); }
    }
    const unresolved = [...open].sort();
    const uncertainty: string[] = [];
    if (as.length === 0) uncertainty.push("no assessed evidence yet");
    if (as.some((a) => a.interpretation_uncertain)) uncertainty.push("some work was ambiguous to interpret");
    const assisted = as.filter((a) => a.assistance !== "none").length;
    if (assisted) uncertainty.push(`${assisted} assessment(s) were assisted (${[...new Set(as.filter((a) => a.assistance !== "none").map((a) => a.assistance))].join(", ")}); they cap the level`);
    if (as.length && !independence) uncertainty.push("independence not confirmed: needs an unassisted, successful transfer task");
    let next: string;
    if (as.length === 0) next = "attempt a small diagnostic or practice task";
    else if (unresolved.length) next = `address unresolved misconception: ${unresolved[0]}`;
    else if (!independence) next = "solve a different problem (transfer) without hints";
    else if (best !== "research_inquiry") next = `work toward ${LEVELS[Math.min(LEVELS.length - 1, (best === "none" ? 0 : levelIndex(best)) + 1)]}`;
    else next = "retrieval review when due";
    out.push({
      competency: c,
      level_reached: best,
      evidence_count: as.length,
      independence_confirmed: independence,
      basis: "assessments of recorded attempts, level capped by the assistance disclosed; no scores or rankings",
      ...(as.length ? { last_evidence_at: as[as.length - 1]!.assessed_at } : {}),
      recurring_misconceptions: [...counts].filter(([, n]) => n >= 2).map(([t]) => t).sort(),
      unresolved_misconceptions: unresolved,
      uncertainty,
      suggested_next: next,
    });
  }
  return out;
}

export interface DueItem { competency: string; due_at: string; overdue_days: number; successful_reviews_in_a_row: number; last_evidence_at: string; reason: string }

/** Spaced-retrieval queue from real history only. Returns competencies, not questions. */
export function reviewQueue(d: Data, now: Date, includeNotDue = false): DueItem[] {
  const byId = new Map(d.activities.map((a) => [a.id, a]));
  const grouped = groupAssessments(d, byId);
  const revsBy = new Map<string, Review[]>();
  for (const r of [...d.reviews].sort((a, b) => ts(a.performed_at) - ts(b.performed_at))) { const l = revsBy.get(r.competency); if (l) l.push(r); else revsBy.set(r.competency, [r]); }
  const comps = new Set<string>([...grouped.keys(), ...revsBy.keys()]);
  const out: DueItem[] = [];
  for (const c of comps) {
    const good = (grouped.get(c) ?? []).filter((a) => a.outcome === "meets" || a.outcome === "partially_meets");
    const revs = revsBy.get(c) ?? [];
    if (good.length === 0 && revs.length === 0) continue;
    let streak = 0;
    for (const r of revs) {
      if (r.outcome === "recalled" && r.assistance === "none") streak++;
      else if (r.outcome === "forgot") streak = 0;
    }
    const times = [...good.map((a) => ts(a.assessed_at)), ...revs.map((r) => ts(r.performed_at))];
    let last = -Infinity;
    for (const t of times) if (t > last) last = t;
    const days = REVIEW_INTERVALS_DAYS[Math.min(streak, REVIEW_INTERVALS_DAYS.length - 1)]!;
    const due = last + days * DAY;
    const overdue = Math.floor((now.getTime() - due) / DAY);
    if (!includeNotDue && now.getTime() < due) continue;
    out.push({ competency: c, due_at: new Date(due).toISOString(), overdue_days: Math.max(0, overdue), successful_reviews_in_a_row: streak, last_evidence_at: new Date(last).toISOString(), reason: revs.length ? `${streak} unassisted recall(s) in a row; interval ${days}d` : `first retention check; interval ${days}d after assessed work` });
  }
  return out.sort((a, b) => b.overdue_days - a.overdue_days || a.competency.localeCompare(b.competency));
}
