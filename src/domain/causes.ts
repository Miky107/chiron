import { compsOf, effective, reviewTime, ts } from "./evidence.js";
import { failedCompetencies, type StudyData } from "./memory.js";
import { ERROR_CAUSES, type ErrorCause, type Item } from "./schema.js";

/** Per-competency tally of the logged causes of misses. */
export interface CauseStat {
  /** Every logged cause, all time. */
  counts: Partial<Record<ErrorCause, number>>;
  total: number;
  /** The cause behind most of the last RECENT_MISSES logged misses, when it recurs; never "other". */
  dominant?: ErrorCause;
}

/** The dominant cause looks only at the latest logged misses, so a repaired weakness stops steering practice. */
export const RECENT_MISSES = 10;
/** A cause is dominant only once it has recurred. */
export const DOMINANT_MIN = 2;

/**
 * The error log (LEARNING_SCIENCE.md, "Error log"). Sources, each counted once per miss:
 *  - a review that missed (partial or forgot) and carries a cause;
 *  - an effective assessment of failed or partial work with a cause, for the competencies it failed;
 *  - an attempt with a cause, unless an effective assessment citing it already carries one (the judge's cause wins).
 */
export function causeCounts(d: StudyData): Map<string, CauseStat> {
  const log: { t: number; c: string; cause: ErrorCause }[] = [];
  for (const r of d.reviews) if (r.cause && r.outcome !== "recalled") log.push({ t: reviewTime(r), c: r.competency, cause: r.cause });
  const acts = new Map(d.activities.map((a) => [a.id, a]));
  const judged = new Set<string>();
  for (const a of effective(d.assessments)) {
    if (!a.cause || (a.outcome !== "does_not_meet" && a.outcome !== "partially_meets")) continue;
    const failed = failedCompetencies(a, compsOf(acts.get(a.activity_id)));
    // An assessment that cannot say which competency failed leaves its attempts' own causes standing.
    if (failed.length) for (const id of a.attempt_ids) judged.add(id);
    for (const c of failed) log.push({ t: ts(a.assessed_at), c, cause: a.cause });
  }
  for (const a of d.attempts) {
    if (!a.cause || judged.has(a.id)) continue;
    for (const c of compsOf(acts.get(a.activity_id))) log.push({ t: ts(a.submitted_at), c, cause: a.cause });
  }
  log.sort((x, y) => x.t - y.t);
  const by = new Map<string, typeof log>();
  for (const e of log) by.set(e.c, [...(by.get(e.c) ?? []), e]);
  const out = new Map<string, CauseStat>();
  for (const [c, es] of by) {
    const counts: CauseStat["counts"] = {};
    for (const e of es) counts[e.cause] = (counts[e.cause] ?? 0) + 1;
    const recent: Partial<Record<ErrorCause, number>> = {};
    for (const e of es.slice(-RECENT_MISSES)) recent[e.cause] = (recent[e.cause] ?? 0) + 1;
    // Ties go to the earlier name in ERROR_CAUSES (concept before procedure before slip ...).
    const top = ERROR_CAUSES.filter((k) => k !== "other").reduce<ErrorCause | undefined>((best, k) => ((recent[k] ?? 0) > (recent[best as ErrorCause] ?? 0) ? k : best), undefined);
    out.set(c, { counts, total: es.length, ...(top && (recent[top] ?? 0) >= DOMINANT_MIN ? { dominant: top } : {}) });
  }
  return out;
}

/** Item kinds that repair each cause. A slip or speed problem is repaired by volume under conditions, not by a new idea. */
const REPAIRS: Record<ErrorCause, ReadonlySet<Item["kind"]>> = {
  concept: new Set(["explain_why", "compare_cases", "method_id", "compare_methods", "key_idea", "proof_reconstruction", "proof_validation", "teach_back"]),
  procedure: new Set(["trace", "parsons", "fill_gap", "modify", "kata", "write_to_tests", "debug", "problem", "predict_output"]),
  recall: new Set(["recall", "definition", "statement", "short_answer", "key_idea"]),
  slip: new Set(["debug", "trace", "predict_output", "proof_validation"]),
  speed: new Set(),
  other: new Set(),
};

/** Whether an item is a targeted repair for a cause: of a fitting kind, or (for speed) a timed item. */
export const repairs = (item: Pick<Item, "kind" | "time_limit_s">, cause: ErrorCause | undefined): boolean =>
  cause === undefined ? false : cause === "speed" ? item.time_limit_s !== undefined : REPAIRS[cause].has(item.kind);

/** What to do about each dominant cause, in one line the agent can act on. */
export const CAUSE_ADVICE: Record<ErrorCause, string> = {
  concept: "misses come from a missing or wrong idea: explain, compare cases, have the learner teach it back, then retest with a new surface",
  procedure: "misses come from the steps: trace and fix a worked procedure, then do full problems without scaffolds",
  slip: "misses are careless slips: checking habits and seeded-bug (debug) items, not re-teaching",
  speed: "answers are right but slow or timed out: timed drills (set time_limit_s) on material already understood",
  recall: "the idea was known but not retrieved: spaced retrieval with no cues, more reviews of this unit",
  other: "causes are unclassified: ask what went wrong each time and record a specific cause",
};
