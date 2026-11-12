import { ChironError } from "../core/errors.js";
import { LEVELS, type Activity, type Assistance, type AssessmentBody, type Attempt, type Competency, type Level, type RediscoveryBody, type Review, type Scaffold } from "./schema.js";

const ASSIST_RANK: Record<Assistance, number> = { none: 0, hint: 1, pair_programming: 2, unknown: 3, generated: 4 };
export const worstAssistance = (xs: Assistance[]): Assistance => xs.reduce<Assistance>((a, b) => (ASSIST_RANK[b] > ASSIST_RANK[a] ? b : a), "none");

/** Highest level an attempt can evidence given the help it received. */
export const LEVEL_CAP: Record<Assistance, Level> = {
  none: "research_inquiry",
  hint: "guided_application",
  pair_programming: "guided_application",
  unknown: "explanation",
  generated: "exposure",
};
export const levelIndex = (l: Level): number => LEVELS.indexOf(l);

/** Highest level a task can evidence given how much of the solution it hands over. Studying a worked example is not solving. */
export const SCAFFOLD_CAP: Record<Scaffold, Level> = { worked_example: "explanation", completion: "guided_application", full_problem: "research_inquiry" };
export const minLevel = (a: Level, b: Level): Level => (levelIndex(a) <= levelIndex(b) ? a : b);
export const levelCap = (assistance: Assistance, scaffold: Scaffold): Level => minLevel(LEVEL_CAP[assistance], SCAFFOLD_CAP[scaffold]);

function violation(message: string, hint?: string): never {
  throw new ChironError("RULE_VIOLATION", message, hint);
}

/** Checks for a new activity. Legacy role=review activities still read, but new ones must use review_record. */
export function validateActivity(a: Pick<Activity, "role" | "transfer_distance" | "relations"> & Partial<Pick<Activity, "competencies" | "uncategorized">>): void {
  if (a.role === "review") violation('role "review" is no longer accepted for new activities', "Record spaced retrieval with review_record (or the plan's review entries); use role practice for a fresh task.");
  if (a.competencies && a.competencies.length === 0 && !a.uncategorized) violation("an activity needs at least one competency", "Name the competencies it practices, or pass uncategorized: true if it truly belongs to none.");
  if (a.transfer_distance && a.role !== "transfer") violation("transfer_distance is only meaningful on a transfer activity");
  if (a.relations.transfer_of && a.role !== "transfer") violation("transfer_of requires role=transfer");
}

export function validateAttempt(a: Pick<Attempt, "assistance">): void {
  const { level, hints } = a.assistance;
  if (level === "none" && hints) violation(`assistance is "none" but ${hints} hint(s) were recorded; use "hint"`, "Any hint, however small, is assistance.");
  if (level === "hint" && hints === 0) violation('assistance is "hint" but hints is 0');
}

export function validateReview(r: Pick<Review, "outcome" | "assistance">): void {
  if (r.assistance === "generated" && r.outcome !== "forgot") violation(`a review whose answer was given to the learner (generated) cannot be "${r.outcome}"`, 'Record it as "forgot" and relearn.');
}

/** Prerequisites must name other competencies and form no cycle. Iterative DFS, O(V + E). */
export function validatePrerequisites(comps: Record<string, Pick<Competency, "prerequisites">>): void {
  const state = new Map<string, 1 | 2>(); // 1 = on the current path, 2 = done
  for (const root of Object.keys(comps)) {
    if (state.has(root)) continue;
    const stack: [string, number][] = [[root, 0]];
    state.set(root, 1);
    while (stack.length) {
      const top = stack[stack.length - 1]!;
      const pre = comps[top[0]]?.prerequisites ?? [];
      if (top[1] >= pre.length) { state.set(top[0], 2); stack.pop(); continue; }
      const p = pre[top[1]++]!;
      if (p === top[0]) violation(`competency ${p} cannot be its own prerequisite`);
      if (state.get(p) === 1) violation(`prerequisite cycle: ${[...stack.map(([c]) => c).slice(stack.findIndex(([c]) => c === p)), p].join(" -> ")}`);
      if (!state.has(p)) { state.set(p, 1); stack.push([p, 0]); }
    }
  }
}

/** Honesty rules for an assessment. Throws RULE_VIOLATION; never silently adjusts. */
export function validateAssessment(b: AssessmentBody, ctx: { assistance: Assistance; activity: Activity }): void {
  const ran = (id: string) => b.checks.find((c) => c.id === id && c.status !== "not_run" && c.executed_by !== "nobody");
  const ids = new Set<string>();
  for (const c of b.checks) {
    if (ids.has(c.id)) violation(`duplicate check id: ${c.id}`);
    ids.add(c.id);
    if (c.status === "not_run") {
      if (!c.reason_not_run) violation(`check ${c.id} is not_run: give reason_not_run`);
      if (c.executed_by !== "nobody") violation(`check ${c.id} is not_run but executed_by is ${c.executed_by}; use "nobody"`);
    } else {
      if (c.executed_by === "nobody") violation(`check ${c.id} has status ${c.status} but executed_by "nobody"; a check that ran needs who ran it`);
      if (!c.performed_at) violation(`check ${c.id} ran: performed_at is required`);
    }
    const env = c.environment;
    if (c.executed_by === "remote_runner" || env?.backend === "remote") {
      if (!c.authorization) violation(`check ${c.id} ran remotely: record who authorized it and the scope (authorization)`, "Remote execution and costs need the user's explicit permission first.");
    }
    if (c.kind === "benchmark" && (c.status === "passed" || c.status === "failed")) {
      if (!env || (!env.metrics && !c.output_sha256)) violation(`benchmark ${c.id} needs real data: environment.metrics or output_sha256`, "Report measured numbers, not a model grade.");
    }
  }

  const dims = Object.entries(b.dimensions);
  for (const [name, d] of dims) {
    if (d.status === "not_assessed" && d.basis === "test_result") violation(`dimension ${name}: not_assessed cannot rest on a test result`);
    if (d.basis === "test_result") {
      if (d.check_ids.length === 0) violation(`dimension ${name}: basis test_result needs check_ids`);
      for (const id of d.check_ids) {
        const c = ran(id);
        if (!c) violation(`dimension ${name}: check ${id} did not run (or is unknown); cannot be a test_result`);
        if (d.status === "meets" && c!.status !== "passed") violation(`dimension ${name} meets, but check ${id} is ${c!.status}`);
      }
    }
  }
  const iv = b.dimensions.independent_verification;
  if (iv.status === "meets") {
    if (iv.basis !== "test_result") violation("independent_verification meets needs basis test_result backed by a check that really ran");
  }
  if (b.dimensions.transfer.status === "meets" && ctx.activity.role !== "transfer") {
    violation("transfer cannot be 'meets' on an activity that is not a transfer task", "Create an activity with role=transfer (a different problem) and assess that.");
  }

  const nothingRead = b.readability === "unreadable";
  if (nothingRead) {
    if (b.outcome !== "inconclusive") violation("unreadable submission: outcome must be inconclusive");
    if (dims.some(([, d]) => d.status !== "not_assessed")) violation("unreadable submission: every dimension must be not_assessed");
    if (b.level_demonstrated) violation("unreadable submission: no level can be demonstrated");
  }
  if (b.readability === "partial" && b.outcome === "meets") violation("partially readable submission cannot be 'meets'");
  if (b.interpretation_uncertain && b.confidence === "high") violation("interpretation is uncertain: confidence cannot be high", "E.g. ambiguous handwriting is not evidence of a math error.");
  if (b.confidence === "high" && !dims.some(([, d]) => d.basis === "test_result")) violation("high confidence needs at least one dimension with basis test_result, backed by a recorded check that was performed", "Any check counts if it really happened: a test_run, or a manual_review, derivation_check, numeric_check or proof_check performed by the agent or user. Otherwise use medium confidence.");
  if (b.outcome === "meets") {
    if (b.dimensions.correctness.status !== "meets") violation("outcome meets requires correctness = meets");
    if (dims.some(([, d]) => d.status === "not_met")) violation("outcome meets contradicts a not_met dimension");
    if (b.confidence === "low") violation("outcome meets needs at least medium confidence");
    if (b.readability !== "full") violation("outcome meets requires a fully readable submission");
  }
  if (b.outcome !== "inconclusive" && dims.every(([, d]) => d.status === "not_assessed")) violation(`outcome ${b.outcome} but no dimension was assessed`);
  if ((b.outcome === "partially_meets" || b.outcome === "does_not_meet") && b.next_steps.length === 0) {
    violation(`outcome ${b.outcome} needs at least one next_step`, "Feedback must say what to do next (feed-forward), not only what was wrong.");
  }
  const tagged = new Set(b.misconceptions.map((m) => m.tag));
  for (const t of b.resolved_misconceptions) if (tagged.has(t)) violation(`misconception ${t} cannot be both present and resolved in the same assessment`);
  if (b.resolved_misconceptions.length && b.outcome !== "meets" && b.outcome !== "partially_meets") violation("resolved_misconceptions need work that at least partially meets the goal");
  if (b.verified.length === 0 && b.unverified.length === 0) violation("state what was verified and what was not (verified[] / unverified[])", "Say plainly what you checked and what you could not.");

  if (b.level_demonstrated) {
    const cap = LEVEL_CAP[ctx.assistance];
    if (levelIndex(b.level_demonstrated) > levelIndex(cap)) {
      violation(`level ${b.level_demonstrated} exceeds what assistance "${ctx.assistance}" can evidence (max ${cap})`, "Lower the level or collect an unassisted attempt.");
    }
    const sc = SCAFFOLD_CAP[ctx.activity.scaffold];
    if (levelIndex(b.level_demonstrated) > levelIndex(sc)) {
      violation(`level ${b.level_demonstrated} exceeds what a ${ctx.activity.scaffold} task can evidence (max ${sc})`, "Fade the scaffold: give a full problem to show more.");
    }
    if (levelIndex(b.level_demonstrated) >= levelIndex("transfer") && (ctx.activity.role !== "transfer" && ctx.activity.role !== "investigation")) {
      violation(`level ${b.level_demonstrated} needs a transfer or investigation activity`);
    }
    if (b.outcome === "does_not_meet" || b.outcome === "inconclusive") violation(`outcome ${b.outcome} cannot demonstrate a level`);
    if (b.outcome === "partially_meets" && levelIndex(b.level_demonstrated) > levelIndex("guided_application")) {
      violation(`a partially met goal evidences at most guided_application, not ${b.level_demonstrated}`);
    }
  }
}

export function validateRediscovery(b: RediscoveryBody): void {
  const read = b.literature_checks.filter((l) => l.access === "read");
  const match = read.some((l) => l.relation === "matches");
  if (b.novelty === "known_prior_art" && !match) violation("known_prior_art needs a literature check with relation=matches that was actually read");
  if (b.novelty === "externally_reviewed" && !b.review) violation("externally_reviewed needs a review record (who, reference); the model cannot review itself");
  if (b.novelty !== "externally_reviewed" && b.review) violation("review is only valid with novelty=externally_reviewed");
  if (b.novelty === "unchecked" && b.literature_checks.some((l) => l.access !== "not_accessed")) violation("novelty is 'unchecked' but literature checks were made: use under_investigation or known_prior_art");
  if (b.novelty === "under_investigation" && b.literature_checks.length === 0) violation("under_investigation needs at least one recorded literature check or plan");
  if (b.literature_consulted_after_reconstruction === "no" && b.literature_checks.some((l) => l.access === "read") === false && b.novelty === "known_prior_art") violation("inconsistent prior-art claim");
}
