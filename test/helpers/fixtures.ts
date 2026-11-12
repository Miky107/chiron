import type { StudyData } from "../../src/domain/memory.js";
import type { Activity, Assessment, AssessmentBody, Attempt, Goal, Hint, Item, Review } from "../../src/domain/schema.js";

/** In-memory record builders for domain tests. Times are `at(day, minute)` from 2026-01-05T10:00Z (a Monday). */
export const P = "chprj_00000000";
let n = 0;
export const id = (p: string): string => `${p}_${String(++n).padStart(8, "0")}`;
export const T0 = Date.UTC(2026, 0, 5, 10);
export const at = (day: number, minute = 0): string => new Date(T0 + day * 86_400_000 + minute * 60_000).toISOString();
export const now = (day: number, minute = 0): Date => new Date(at(day, minute));

const dim = (status: "meets" | "partial" | "not_met" | "not_assessed" = "meets") => ({ status, basis: "model_judgment" as const, check_ids: [] });

export function act(over: Partial<Activity> = {}): Activity {
  return { schema: "chiron.activity/v2", uncategorized: false, id: id("chact"), project_id: P, title: "t", kind: "other", role: "practice", scaffold: "full_problem", goal: "g", success_condition: "s", competencies: ["c"], sources: [], relations: {}, created_at: at(0), ...over } as Activity;
}
export function body(over: Partial<AssessmentBody> = {}): AssessmentBody {
  return {
    evaluator: { kind: "model", name: "t" }, readability: "full", dimensions: { correctness: dim(), reasoning: dim(), transfer: dim("not_assessed"), independent_verification: dim("not_assessed") },
    checks: [], outcome: "meets", level_demonstrated: "independent_solution", confidence: "medium", interpretation_uncertain: false, misconceptions: [], resolved_misconceptions: [],
    summary: "s", feedback: "f", limitations: [], verified: ["read"], unverified: [], next_steps: [], ...over,
  } as AssessmentBody;
}
export function attempt(a: Activity, when: string, over: Partial<Attempt> = {}): Attempt {
  return {
    schema: "chiron.attempt/v2", id: id("chatt"), project_id: P, activity_id: a.id, submitted_at: when, created_at: when, artifacts: [], type: "solution", summary: "s", fidelity: "summary", status: "submitted", first_try: true, hint_max_rung: 0,
    assistance: { level: "none", evidence: "observed", derived_from_hints: false }, self_assessment: {}, ...over,
  } as unknown as Attempt;
}
export function asm(a: Activity, when: string, over: Partial<Assessment> = {}): Assessment {
  const fail = over.outcome === "does_not_meet" ? { level_demonstrated: undefined, next_steps: [{ type: "practice", description: "x" }] } : {};
  return { ...body(), ...fail, schema: "chiron.assessment/v2", id: id("chasm"), project_id: P, activity_id: a.id, attempt_ids: [], assessed_at: when, assistance: "none", artifacts: [], changed_since_attempt: [], tool_version: "x", ...over } as Assessment;
}
export const rev = (when: string, outcome: Review["outcome"], over: Partial<Review> = {}): Review =>
  ({ schema: "chiron.review/v2", id: id("chrev"), project_id: P, competency: "c", performed_at: when, outcome, assistance: "none", transfer_probe: false, artifacts: [], created_at: when, hint_rung: 0, easy_accepted: false, ...over }) as Review;
export const item = (over: Partial<Item> = {}): Item =>
  ({ schema: "chiron.item/v1", id: id("itm"), project_id: P, competency: "c", kind: "recall", prompt: "p", surface: [], transfer_distance: "same", scaffold: "full_problem", schedule: "competency", author: "learner", vetted: true, sources: [], external_refs: [], retired: false, created_at: at(0), ...over }) as Item;
export const goal = (over: Partial<Goal> = {}): Goal =>
  ({ schema: "chiron.goal/v1", id: id("gol"), project_id: P, title: "g", competencies: ["c"], desired_retention: 0.9, daily_budget_min: 20, status: "active", created_at: at(0), ...over }) as Goal;
export const hint = (when: string, rung: number, over: Partial<Hint> = {}): Hint =>
  ({ schema: "chiron.hint/v1", id: id("hnt"), project_id: P, rung, requested_by: "learner", after_attempt: false, summary: "h", given_at: when, competency: "c", ...over }) as Hint;
export const study = (over: Partial<StudyData> = {}): StudyData => ({ activities: [], attempts: [], assessments: [], reviews: [], competencies: {}, ...over });

/** Three spaced correct reviews in one session on `day`: acquisition by retrieval practice. */
export const acquire = (day: number, c = "c", session = `ses_acq${day}`): Review[] =>
  [0, 3, 6].map((m) => rev(at(day, m), "recalled", { competency: c, session_id: session }));
