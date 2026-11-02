import { levelIndex } from "./rules.js";
import { LEVELS, type Activity, type Assessment, type Level, type Review } from "./schema.js";
import { calibration, compsOf, DAY, effective, evidencedLevel, groupBy, isSuccess, ts, type Calibration, type Data } from "./evidence.js";

export type { Data } from "./evidence.js";

/** A prerequisite counts as met once it has been applied with at most light guidance. */
const PREREQ_LEVEL: Level = "guided_application";

export interface CompetencyProgress {
  competency: string;
  level_reached: Level | "none";
  /** provisional: one task supports the level; corroborated: two or more different tasks do. */
  level_status: "none" | "provisional" | "corroborated";
  evidence_count: number;
  independence_confirmed: boolean;
  /** An unassisted success at least a day after the first success: performance that lasted, not just performance. */
  retention_confirmed: boolean;
  /** Independence, retention, corroboration and no open misconceptions, all at once. */
  mastery_claim_supported: boolean;
  basis: string;
  last_evidence_at?: string;
  recurring_misconceptions: string[];
  unresolved_misconceptions: string[];
  blocked_by: string[];
  calibration: Calibration;
  uncertainty: string[];
  suggested_next: string;
  rationale: string;
}

interface Facts {
  as: Assessment[];
  revs: Review[];
  best: Level | "none";
  supporting: number;
  independence: boolean;
  retention: boolean;
  unassistedSuccess: boolean;
  fullProblemSuccess: boolean;
  anySuccess: boolean;
  unresolved: string[];
  recurring: string[];
}

function facts(as: Assessment[], revs: Review[], byId: Map<string, Activity>): Facts {
  let best: Level | "none" = "none";
  const levels = as.map((a) => evidencedLevel(a, byId.get(a.activity_id)));
  for (const l of levels) if (l && (best === "none" || levelIndex(l) > levelIndex(best))) best = l;
  const supportingActs = new Set<string>();
  if (best !== "none") as.forEach((a, i) => { const l = levels[i]; if (l && levelIndex(l) >= levelIndex(best as Level)) supportingActs.add(a.activity_id); });

  const independence = as.some((a) => a.outcome === "meets" && a.assistance === "none" && byId.get(a.activity_id)?.role === "transfer");
  const unassistedSuccess = as.some((a) => a.outcome === "meets" && a.assistance === "none");
  const fullProblemSuccess = as.some((a) => isSuccess(a) && (byId.get(a.activity_id)?.scaffold ?? "full_problem") === "full_problem");

  // Retention: first success of any kind, then an unassisted success at least one day later (assessment or review).
  const successes: { t: number; unassisted: boolean }[] = [
    ...as.filter(isSuccess).map((a) => ({ t: ts(a.assessed_at), unassisted: a.outcome === "meets" && a.assistance === "none" })),
    ...revs.filter((r) => r.outcome === "recalled").map((r) => ({ t: ts(r.performed_at), unassisted: r.assistance === "none" })),
  ];
  let first = Infinity;
  for (const s of successes) if (s.t < first) first = s.t;
  const retention = successes.some((s) => s.unassisted && s.t - first >= DAY);

  // Misconceptions close only when a later assessment explicitly records them as resolved (absence is not correction).
  const counts = new Map<string, number>();
  const open = new Set<string>();
  for (const a of as) {
    for (const t of a.resolved_misconceptions) open.delete(t);
    for (const m of a.misconceptions) { counts.set(m.tag, (counts.get(m.tag) ?? 0) + 1); open.add(m.tag); }
  }
  return {
    as, revs, best, supporting: supportingActs.size, independence, retention, unassistedSuccess, fullProblemSuccess,
    anySuccess: as.some(isSuccess), unresolved: [...open].sort(),
    recurring: [...counts].filter(([, n]) => n >= 2).map(([t]) => t).sort(),
  };
}

const prereqMet = (f: Facts | undefined): boolean => !!f && f.best !== "none" && levelIndex(f.best) >= levelIndex(PREREQ_LEVEL);

/** First matching rule wins; the order follows the evidence on what most limits learning next. */
function next(f: Facts, blocked: string[], corroborated: boolean): { text: string; why: string } {
  if (f.as.length === 0 && blocked.length) return { text: `start with prerequisite ${blocked[0]}`, why: "new material builds on what is already learned" };
  if (f.as.length === 0) return { text: "a short diagnostic: let the learner try before any explanation", why: "pretesting reveals what the learner already knows and primes later learning" };
  if (f.unresolved.length) return { text: `a targeted task that contrasts misconception "${f.unresolved[0]}" with the correct idea`, why: "unaddressed misconceptions persist; correct them explicitly, then record resolved_misconceptions" };
  if (blocked.length) return { text: `strengthen prerequisite ${blocked[0]}`, why: "a prerequisite has no evidence of guided application yet" };
  if (!f.anySuccess) return { text: "study a worked example, explain each step, then retry a similar problem", why: "novices learn more from worked examples than from repeated unsuccessful search" };
  if (!f.fullProblemSuccess) return { text: "the same idea as a full problem, without the worked steps", why: "fade the scaffold: support that is no longer needed limits what can be shown" };
  if (!f.unassistedSuccess) return { text: "a similar task without hints", why: "assisted success shows performance with help, not independent skill" };
  if (!f.retention) return { text: "retrieve it from memory after at least a day, without notes", why: "a delayed, unassisted success is the evidence that learning lasted" };
  if (!f.independence) return { text: "a transfer task: a different problem using the same idea, without hints", why: "independence is confirmed only by unassisted transfer" };
  if (!corroborated) return { text: "a second, different task at the same level", why: "a single task is weak evidence; corroborate it" };
  if (f.best !== "none" && f.best !== "research_inquiry") return { text: `work toward ${LEVELS[levelIndex(f.best) + 1]}`, why: "the current level is corroborated" };
  return { text: "spaced retrieval review when due", why: "maintain what is learned" };
}

export function progress(d: Data, filter?: string): CompetencyProgress[] {
  const byId = new Map(d.activities.map((a) => [a.id, a]));
  const attemptsById = new Map(d.attempts.map((a) => [a.id, a]));
  const grouped = groupBy(effective(d.assessments), (a) => compsOf(byId.get(a.activity_id)));
  const revsBy = groupBy([...d.reviews].sort((a, b) => ts(a.performed_at) - ts(b.performed_at)), (r) => [r.competency]);
  const comps = new Set<string>(Object.keys(d.competencies));
  for (const a of d.activities) for (const c of compsOf(a)) comps.add(c);
  for (const r of d.reviews) comps.add(r.competency);

  // Facts for every competency first, so prerequisites can be checked in O(1) each.
  const all = new Map<string, Facts>();
  for (const c of comps) all.set(c, facts(grouped.get(c) ?? [], revsBy.get(c) ?? [], byId));

  const out: CompetencyProgress[] = [];
  for (const c of [...comps].sort()) {
    if (filter && c !== filter) continue;
    const f = all.get(c)!;
    const blocked = (d.competencies[c]?.prerequisites ?? []).filter((p) => p !== c && !prereqMet(all.get(p)));
    const status = f.best === "none" ? "none" : f.supporting >= 2 ? "corroborated" : "provisional";
    const cal = calibration(f.as, attemptsById);
    const uncertainty: string[] = [];
    if (f.as.length === 0) uncertainty.push("no assessed evidence yet");
    if (f.as.some((a) => a.interpretation_uncertain)) uncertainty.push("some work was ambiguous to interpret");
    const assisted = [...new Set(f.as.filter((a) => a.assistance !== "none").map((a) => a.assistance))];
    if (assisted.length) uncertainty.push(`some assessments were assisted (${assisted.join(", ")}); they cap the level`);
    if (f.as.some((a) => (byId.get(a.activity_id)?.scaffold ?? "full_problem") !== "full_problem")) uncertainty.push("some tasks were scaffolded (worked example or completion); they cap the level");
    if (status === "provisional") uncertainty.push("the level rests on a single task");
    if (f.as.length && !f.retention) uncertainty.push("retention not confirmed: no unassisted success a day or more after the first");
    if (f.as.length && !f.independence) uncertainty.push("independence not confirmed: needs an unassisted, successful transfer task");
    if (cal.overconfident >= 2 && cal.overconfident * 2 >= cal.rated) uncertainty.push("the learner's confidence often exceeds their results (overconfidence)");
    const n = next(f, blocked, status === "corroborated");
    const last = f.as[f.as.length - 1];
    out.push({
      competency: c,
      level_reached: f.best,
      level_status: status,
      evidence_count: f.as.length,
      independence_confirmed: f.independence,
      retention_confirmed: f.retention,
      mastery_claim_supported: f.independence && f.retention && status === "corroborated" && f.unresolved.length === 0,
      basis: "assessments in force (superseded ones excluded), level capped by assistance and task scaffold, plus spaced reviews; no scores or rankings",
      ...(last ? { last_evidence_at: last.assessed_at } : {}),
      recurring_misconceptions: f.recurring,
      unresolved_misconceptions: f.unresolved,
      blocked_by: blocked,
      calibration: cal,
      uncertainty,
      suggested_next: n.text,
      rationale: n.why,
    });
  }
  return out;
}
