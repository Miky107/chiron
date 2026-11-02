import { levelIndex } from "./rules.js";
import { LEVELS, type Activity, type Assessment, type Level, type Review } from "./schema.js";
import { calibration, compsOf, DAY, effective, evidencedLevel, groupBy, isSuccess, reviewTime, ts, type Calibration, type Data } from "./evidence.js";

export type { Data } from "./evidence.js";

/** A prerequisite counts as met once it has been applied with at most light guidance. */
const PREREQ_LEVEL: Level = "guided_application";

export interface CompetencyProgress {
  competency: string;
  level_reached: Level | "none";
  /** provisional: evidence shows the level; corroborated: two or more different, fully met tasks do. */
  level_status: "none" | "provisional" | "corroborated";
  evidence_count: number;
  independence_confirmed: boolean;
  /** An unassisted success at least a day after the first success: performance that lasted, not just performance. */
  retention_confirmed: boolean;
  /** Independence, retention, two different unaided full-problem tasks at independent_solution or above, and no open misconceptions. */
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
  lapsed: boolean;
  unassistedSuccess: boolean;
  fullProblemSuccess: boolean;
  anySuccess: boolean;
  /** Distinct activities fully met without help on a full problem at independent_solution or above. */
  solidTasks: number;
  unresolved: string[];
  recurring: string[];
}

/** Global misconception history: each assessment's position in time order, and the last position at which each tag was resolved. */
interface MisconceptionIndex { order: Map<Assessment, number>; lastResolved: Map<string, number> }

function misconceptionIndex(all: Assessment[]): MisconceptionIndex {
  const order = new Map<Assessment, number>();
  const lastResolved = new Map<string, number>();
  all.forEach((a, i) => { order.set(a, i); for (const t of a.resolved_misconceptions) lastResolved.set(t, i); });
  return { order, lastResolved };
}

function facts(as: Assessment[], revs: Review[], byId: Map<string, Activity>, mi: MisconceptionIndex): Facts {
  const scaffoldOf = (a: Assessment) => byId.get(a.activity_id)?.scaffold ?? "full_problem";
  let best: Level | "none" = "none";
  const levels = as.map((a) => evidencedLevel(a, byId.get(a.activity_id)));
  for (const l of levels) if (l && (best === "none" || levelIndex(l) > levelIndex(best))) best = l;
  const supportingActs = new Set<string>();
  // Only fully met tasks corroborate a level; partly met work can show a level but also shows errors.
  if (best !== "none") as.forEach((a, i) => { const l = levels[i]; if (l && a.outcome === "meets" && levelIndex(l) >= levelIndex(best as Level)) supportingActs.add(a.activity_id); });

  const unassistedFull = (a: Assessment) => a.outcome === "meets" && a.assistance === "none" && scaffoldOf(a) === "full_problem";
  // Independence: an unassisted, fully solved transfer task that was assessed at the transfer level.
  const independence = as.some((a, i) => unassistedFull(a) && byId.get(a.activity_id)?.role === "transfer" && levelIndex(levels[i] ?? "exposure") >= levelIndex("transfer"));
  const unassistedSuccess = as.some(unassistedFull);
  const fullProblemSuccess = as.some((a) => isSuccess(a) && scaffoldOf(a) === "full_problem");
  // Generated answers are not the learner's own work: they show exposure but start neither retention nor review.
  const anySuccess = as.some((a) => isSuccess(a) && a.assistance !== "generated");
  const solid = new Set<string>();
  as.forEach((a, i) => { if (unassistedFull(a) && levelIndex(levels[i] ?? "exposure") >= levelIndex("independent_solution")) solid.add(a.activity_id); });

  // Retention: after an assessed success, an unassisted success at least a day after the first success
  // (assessment or review). A later forgotten review means it has lapsed until shown again.
  const successes: { t: number; unassisted: boolean }[] = [
    ...as.filter(isSuccess).map((a) => ({ t: ts(a.assessed_at), unassisted: unassistedFull(a) })),
    ...revs.filter((r) => r.outcome === "recalled").map((r) => ({ t: reviewTime(r), unassisted: r.assistance === "none" })),
  ];
  let first = Infinity;
  let lastUnassisted = -Infinity;
  for (const s of successes) { if (s.t < first) first = s.t; if (s.unassisted && s.t > lastUnassisted) lastUnassisted = s.t; }
  let lastForgot = -Infinity;
  for (const r of revs) if (r.outcome === "forgot") lastForgot = Math.max(lastForgot, reviewTime(r));
  const shown = anySuccess && successes.some((s) => s.unassisted && s.t - first >= DAY);
  const lapsed = shown && lastForgot > lastUnassisted;

  // Misconceptions close only when a later assessment (on any competency) records them resolved; absence is not correction.
  const counts = new Map<string, number>();
  const lastTagged = new Map<string, number>();
  for (const a of as) for (const m of a.misconceptions) { counts.set(m.tag, (counts.get(m.tag) ?? 0) + 1); lastTagged.set(m.tag, mi.order.get(a) ?? 0); }
  const unresolved = [...lastTagged].filter(([t, i]) => i > (mi.lastResolved.get(t) ?? -1)).map(([t]) => t).sort();
  return {
    as, revs, best, supporting: supportingActs.size, independence, retention: shown && !lapsed, lapsed, unassistedSuccess, fullProblemSuccess,
    anySuccess, solidTasks: solid.size, unresolved, recurring: [...counts].filter(([, n]) => n >= 2).map(([t]) => t).sort(),
  };
}

const prereqMet = (f: Facts | undefined): boolean => !!f && f.best !== "none" && levelIndex(f.best) >= levelIndex(PREREQ_LEVEL);

/** First matching rule wins; the order follows the evidence on what most limits learning next. */
function next(f: Facts, blocked: string[], corroborated: boolean): { text: string; why: string } {
  if (f.as.length === 0 && blocked.length) return { text: `start with prerequisite ${blocked[0]}`, why: "new material builds on what is already learned" };
  if (f.as.length === 0) return { text: "a short diagnostic: let the learner try before any explanation", why: "pretesting reveals what the learner already knows and primes later learning" };
  if (f.as.every((a) => a.outcome === "inconclusive")) return { text: "resubmit the work in a readable, complete form (or reassess it)", why: "an inconclusive assessment is no evidence either way; nothing should be inferred from it" };
  if (f.unresolved.length) return { text: `a targeted task that contrasts misconception "${f.unresolved[0]}" with the correct idea`, why: "unaddressed misconceptions persist; correct them explicitly, then record resolved_misconceptions" };
  if (blocked.length) return { text: `strengthen prerequisite ${blocked[0]}`, why: "a prerequisite has no evidence of guided application yet" };
  if (!f.anySuccess) return { text: "study a worked example, explain each step, then retry a similar problem", why: "novices learn more from worked examples than from repeated unsuccessful search" };
  if (!f.fullProblemSuccess) return { text: "the same idea as a full problem, without the worked steps", why: "fade the scaffold: support that is no longer needed limits what can be shown" };
  if (!f.unassistedSuccess && f.as.some((a) => a.outcome === "partially_meets" && a.assistance === "none")) return { text: "a similar full problem, applying the feedback until it is fully correct", why: "partly correct work shows the idea but not yet a reliable skill" };
  if (!f.unassistedSuccess) return { text: "a similar task without hints", why: "assisted success shows performance with help, not independent skill" };
  if (f.lapsed) return { text: "relearn it, then retrieve it again without notes in a day", why: "it was forgotten at the last review; successive relearning restores it" };
  if (!f.retention) return { text: "retrieve it from memory after at least a day, without notes", why: "a delayed, unassisted success is the evidence that learning lasted" };
  if (!f.independence) return { text: "a transfer task: a different problem using the same idea, without hints", why: "independence is confirmed only by unassisted transfer" };
  if (f.solidTasks < 2) return { text: "another different full problem, without hints", why: "one unaided task is weak evidence of independent skill; corroborate it" };
  if (!corroborated) return { text: "a second, different task at the same level", why: "a single task is weak evidence; corroborate it" };
  if (f.best !== "none" && f.best !== "research_inquiry") return { text: `work toward ${LEVELS[levelIndex(f.best) + 1]}`, why: "the current level is corroborated" };
  return { text: "spaced retrieval review when due", why: "maintain what is learned" };
}

export function progress(d: Data, filter?: string): CompetencyProgress[] {
  const byId = new Map(d.activities.map((a) => [a.id, a]));
  const attemptsById = new Map(d.attempts.map((a) => [a.id, a]));
  const inForce = effective(d.assessments);
  const mi = misconceptionIndex(inForce);
  const grouped = groupBy(inForce, (a) => compsOf(byId.get(a.activity_id)));
  const revsBy = groupBy([...d.reviews].sort((a, b) => reviewTime(a) - reviewTime(b)), (r) => [r.competency]);
  const comps = new Set<string>(Object.keys(d.competencies));
  for (const a of d.activities) for (const c of compsOf(a)) comps.add(c);
  for (const r of d.reviews) comps.add(r.competency);

  // Facts for every competency first, so prerequisites can be checked in O(1) each.
  const all = new Map<string, Facts>();
  for (const c of comps) all.set(c, facts(grouped.get(c) ?? [], revsBy.get(c) ?? [], byId, mi));

  const out: CompetencyProgress[] = [];
  for (const c of [...comps].sort()) {
    if (filter && c !== filter) continue;
    const f = all.get(c)!;
    const blocked = (d.competencies[c]?.prerequisites ?? []).filter((p) => p !== c && !prereqMet(all.get(p)));
    const status = f.best === "none" ? "none" : f.supporting >= 2 ? "corroborated" : "provisional";
    const cal = calibration(f.as, attemptsById, f.revs);
    const uncertainty: string[] = [];
    if (f.as.length === 0) uncertainty.push("no assessed evidence yet");
    if (f.as.some((a) => a.interpretation_uncertain)) uncertainty.push("some work was ambiguous to interpret");
    const assisted = [...new Set(f.as.filter((a) => a.assistance !== "none").map((a) => a.assistance))];
    // Caps only matter while no unaided full-problem success exists.
    if (!f.unassistedSuccess && assisted.length) uncertainty.push(`assisted work (${assisted.join(", ")}) caps the level; no unassisted full-problem success yet`);
    if (!f.unassistedSuccess && f.as.some((a) => (byId.get(a.activity_id)?.scaffold ?? "full_problem") !== "full_problem")) uncertainty.push("scaffolded tasks (worked example or completion) cap the level; no unassisted full-problem success yet");
    if (status === "provisional") uncertainty.push("the level rests on a single task");
    if (f.lapsed) uncertainty.push("retention lapsed: forgotten at the most recent review");
    else if (f.as.length && !f.retention) uncertainty.push("retention not confirmed: no unassisted success a day or more after the first");
    if (f.as.length && !f.independence) uncertainty.push("independence not confirmed: needs an unassisted transfer task, fully solved and assessed at the transfer level");
    if (cal.high_confidence_errors) uncertainty.push("some answers given with high confidence were wrong; revisit them later, since corrected confident errors can return");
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
      mastery_claim_supported: f.independence && f.retention && f.solidTasks >= 2 && f.unresolved.length === 0,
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
