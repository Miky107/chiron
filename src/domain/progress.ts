import { levelIndex } from "./rules.js";
import { LEVELS, type Activity, type Assessment, type ExternalRef, type Item, type Level, type Review } from "./schema.js";
import { confidenceCounts, type ConfidenceCounts } from "./calibration.js";
import { compsOf, effective, evidencedLevel, groupBy, isSuccess, reviewTime } from "./evidence.js";
import { mastery, misconceptionState, type MasteryCondition, type Status } from "./mastery.js";
import { memoryStates, trialsOf, type MemoryState, type StudyData, type Trial } from "./memory.js";

export type { Data } from "./evidence.js";

/** Item kinds that are whole problems: an unaided success on one corroborates independent solution like an activity does. */
const PROBLEM_KINDS = new Set<Item["kind"]>(["problem", "kata", "write_to_tests", "debug", "modify", "proof_reconstruction"]);

/** A prerequisite counts as met once it has been applied with at most light guidance. */
const PREREQ_LEVEL: Level = "guided_application";

export interface CompetencyProgress {
  competency: string;
  level_reached: Level | "none";
  /** provisional: evidence shows the level; corroborated: two or more different, fully met tasks do. */
  level_status: "none" | "provisional" | "corroborated";
  evidence_count: number;
  independence_confirmed: boolean;
  /** An unaided first-try success at least a day after acquisition, and not lapsed since: performance that lasted. */
  retention_confirmed: boolean;
  /** not_started · learning · acquired · retained · durable · independent · mastered (§10). */
  status: Status;
  /** The latest first try failed and no unaided success has followed. */
  lapsed: boolean;
  /** All six mastery conditions hold (§10.3); `mastery_missing` names the ones that do not. */
  mastery_claim_supported: boolean;
  mastery_missing: MasteryCondition[];
  memory: { stability_days?: number; retrievability_now?: number; due_at?: string; lapses: number; relearn_days: number; first_tries: number };
  basis: string;
  last_evidence_at?: string;
  recurring_misconceptions: string[];
  unresolved_misconceptions: string[];
  blocked_by: string[];
  /** The competency's declared prerequisites, met or not. */
  prerequisites: string[];
  /** External references on the competency and its live items, deduplicated and passed through as given. */
  refs: ExternalRef[];
  calibration: ConfidenceCounts;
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

function facts(as: Assessment[], revs: Review[], byId: Map<string, Activity>, mem: MemoryState | undefined, mis: { open: string[]; recurring: string[] }): Facts {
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

  const lapsed = !!mem?.lapsed;
  const open = mis.open;
  return {
    as, revs, best, supporting: supportingActs.size, independence, retention: !!mem?.retained && !lapsed, lapsed, unassistedSuccess, fullProblemSuccess,
    anySuccess, solidTasks: solid.size, unresolved: open, recurring: mis.recurring,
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

export interface ProgressOpts { now?: Date; trials?: Trial[]; states?: Map<string, MemoryState> }

/** Per-competency progress. Pass `now` for reproducible memory fields (defaults to the clock). */
export function progress(d: StudyData, filter?: string, opts: ProgressOpts = {}): CompetencyProgress[] {
  const byId = new Map(d.activities.map((a) => [a.id, a]));
  const attemptsById = new Map(d.attempts.map((a) => [a.id, a]));
  const items = new Map((d.items ?? []).map((i) => [i.id, i]));
  const inForce = effective(d.assessments);
  const trials = opts.trials ?? trialsOf(d);
  const states = opts.states ?? memoryStates(d, { now: opts.now ?? new Date() }, trials);
  const mis = misconceptionState(inForce, d.activities, d.reviews);
  const grouped = groupBy(inForce, (a) => compsOf(byId.get(a.activity_id)));
  const revsBy = groupBy([...d.reviews].sort((a, b) => reviewTime(a) - reviewTime(b)), (r) => [r.competency]);
  const comps = new Set<string>(Object.keys(d.competencies));
  for (const a of d.activities) for (const c of compsOf(a)) comps.add(c);
  for (const r of d.reviews) comps.add(r.competency);

  // Facts for every competency first, so prerequisites can be checked in O(1) each.
  const all = new Map<string, Facts>();
  for (const c of comps) all.set(c, facts(grouped.get(c) ?? [], revsBy.get(c) ?? [], byId, states.get(c), { open: mis.open.get(c) ?? [], recurring: mis.recurring.get(c) ?? [] }));
  const byComp = groupBy(trials, (t) => [t.competency]);
  const itemRefs = groupBy((d.items ?? []).filter((i) => !i.retired), (i) => [i.competency]);

  const out: CompetencyProgress[] = [];
  for (const c of [...comps].sort()) {
    if (filter && c !== filter) continue;
    const f = all.get(c)!;
    const blocked = (d.competencies[c]?.prerequisites ?? []).filter((p) => p !== c && !prereqMet(all.get(p)));
    const status = f.best === "none" ? "none" : f.supporting >= 2 ? "corroborated" : "provisional";
    const cal = confidenceCounts(f.as, attemptsById, f.revs);
    const uncertainty: string[] = [];
    if (f.as.length === 0) uncertainty.push("no assessed evidence yet");
    if (f.as.some((a) => a.interpretation_uncertain)) uncertainty.push("some work was ambiguous to interpret");
    const assisted = [...new Set(f.as.filter((a) => a.assistance !== "none").map((a) => a.assistance))];
    // Caps only matter while no unaided full-problem success exists.
    if (!f.unassistedSuccess && assisted.length) uncertainty.push(`assisted work (${assisted.join(", ")}) caps the level; no unassisted full-problem success yet`);
    if (!f.unassistedSuccess && f.as.some((a) => (byId.get(a.activity_id)?.scaffold ?? "full_problem") !== "full_problem")) uncertainty.push("scaffolded tasks (worked example or completion) cap the level; no unassisted full-problem success yet");
    if (status === "provisional") uncertainty.push("the level rests on a single task");
    if (f.lapsed) uncertainty.push("retention lapsed: forgotten at the most recent review");
    else if (f.as.length && !f.retention) uncertainty.push("retention not confirmed: no unaided first-try success a day or more after it was acquired");
    if (f.as.length && !f.independence) uncertainty.push("independence not confirmed: needs an unassisted transfer task, fully solved and assessed at the transfer level");
    if (cal.high_confidence_errors) uncertainty.push("some answers given with high confidence were wrong; revisit them later, since corrected confident errors can return");
    if (cal.overconfident >= 2 && cal.overconfident * 2 >= cal.rated) uncertainty.push("the learner's confidence often exceeds their results (overconfidence)");
    const n = next(f, blocked, status === "corroborated");
    const mem = states.get(c);
    const ct = byComp.get(c) ?? [];
    const solidItems = new Set(ct.filter((t) => t.counted && t.correct && t.unaided && t.source === "review" && t.item_id && PROBLEM_KINDS.has(items.get(t.item_id)?.kind ?? "recall")).map((t) => t.item_id));
    const ms = mastery({ competency: c, state: mem, independent: f.independence, corroborating: f.solidTasks + solidItems.size, open_misconceptions: f.unresolved, trials: ct, items, activities: byId });
    const last = f.as[f.as.length - 1];
    out.push({
      competency: c,
      level_reached: f.best,
      level_status: status,
      evidence_count: f.as.length,
      independence_confirmed: f.independence,
      retention_confirmed: f.retention,
      status: ms.status,
      lapsed: f.lapsed,
      mastery_claim_supported: ms.mastery_claim_supported,
      mastery_missing: ms.mastery_missing,
      memory: {
        ...(mem?.s !== undefined ? { stability_days: Math.round(mem.s * 10) / 10 } : {}), ...(mem?.r_now !== undefined ? { retrievability_now: Math.round(mem.r_now * 100) / 100 } : {}),
        ...(mem?.due_at ? { due_at: mem.due_at } : {}), lapses: mem?.lapses ?? 0, relearn_days: mem?.relearn_days ?? 0, first_tries: mem?.first_tries ?? 0,
      },
      basis: "assessments in force (superseded ones excluded), level capped by assistance and task scaffold, plus spaced reviews; no scores or rankings",
      ...(last ? { last_evidence_at: last.assessed_at } : {}),
      recurring_misconceptions: f.recurring,
      unresolved_misconceptions: f.unresolved,
      blocked_by: blocked,
      prerequisites: [...(d.competencies[c]?.prerequisites ?? [])],
      refs: refsOf([d.competencies[c]?.external_refs ?? [], ...(itemRefs.get(c) ?? []).map((i) => i.external_refs ?? [])]),
      calibration: cal,
      uncertainty,
      suggested_next: n.text,
      rationale: n.why,
    });
  }
  return out;
}

/** The competency's own references first, then its items' sorted by system and id; two are the same when every field matches. */
function refsOf([own, ...items]: ExternalRef[][]): ExternalRef[] {
  const key = (r: ExternalRef) => JSON.stringify([r.system, r.id, r.url ?? null]);
  const rest = items.flat().sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
  const seen = new Map<string, ExternalRef>();
  for (const r of [...(own ?? []), ...rest]) {
    if (!seen.has(key(r))) seen.set(key(r), r);
  }
  return [...seen.values()];
}
