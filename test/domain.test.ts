import { describe, expect, it } from "vitest";
import { progress } from "../src/domain/progress.js";
import { reviewQueue, reviewStep } from "../src/domain/review.js";
import { validateActivity, validateAssessment, validateAttempt, validatePrerequisites, validateReview } from "../src/domain/rules.js";
import type { Activity, Assessment, AssessmentBody, Attempt, Review } from "../src/domain/schema.js";

const P = "chprj_00000000";
let n = 0;
const id = (p: string) => `${p}_${String(++n).padStart(8, "0")}`;
const day = (d: number) => new Date(Date.UTC(2026, 0, 1 + d)).toISOString().replace(/\.\d+Z$/, "Z");
const dim = (status: "meets" | "partial" | "not_met" | "not_assessed" = "meets") => ({ status, basis: "model_judgment" as const, check_ids: [] });

function act(over: Partial<Activity> = {}): Activity {
  return { schema: "chiron.activity/v2", uncategorized: false, id: id("chact"), project_id: P, title: "t", kind: "other", role: "practice", scaffold: "full_problem", goal: "g", success_condition: "s", competencies: ["c"], sources: [], relations: {}, created_at: day(0), ...over } as Activity;
}
function body(over: Partial<AssessmentBody> = {}): AssessmentBody {
  return {
    evaluator: { kind: "model", name: "t" }, readability: "full", dimensions: { correctness: dim(), reasoning: dim(), transfer: dim("not_assessed"), independent_verification: dim("not_assessed") },
    checks: [], outcome: "meets", level_demonstrated: "independent_solution", confidence: "medium", interpretation_uncertain: false, misconceptions: [], resolved_misconceptions: [],
    summary: "s", feedback: "f", limitations: [], verified: ["read"], unverified: [], next_steps: [], ...over,
  } as AssessmentBody;
}
function asm(a: Activity, at: number, over: Partial<Assessment> = {}): Assessment {
  return { ...body(), schema: "chiron.assessment/v2", id: id("chasm"), project_id: P, activity_id: a.id, attempt_ids: [id("chatt")], assessed_at: day(at), assistance: "none", artifacts: [], changed_since_attempt: [], tool_version: "x", ...over } as Assessment;
}
const rev = (at: number, outcome: Review["outcome"], assistance: Review["assistance"] = "none"): Review =>
  ({ schema: "chiron.review/v2", id: id("chrev"), project_id: P, competency: "c", performed_at: day(at), outcome, assistance, transfer_probe: false, artifacts: [], created_at: day(at), hint_rung: 0, easy_accepted: false }) as Review;
const data = (activities: Activity[], assessments: Assessment[], reviews: Review[] = [], extra: Partial<Parameters<typeof progress>[0]> = {}) => ({ activities, attempts: [], assessments, reviews, competencies: {}, ...extra });
const only = (d: ReturnType<typeof data>, c = "c") => progress(d, c)[0]!;

describe("rules grounded in the learning-science review", () => {
  it("caps the level by scaffold: a worked example is not a solution", () => {
    const we = act({ scaffold: "worked_example" });
    expect(() => validateAssessment(body({ level_demonstrated: "guided_application" }), { assistance: "none", activity: we })).toThrow(/worked_example/);
    expect(() => validateAssessment(body({ level_demonstrated: "explanation" }), { assistance: "none", activity: we })).not.toThrow();
  });
  it("requires feed-forward when the goal is not met", () => {
    expect(() => validateAssessment(body({ outcome: "does_not_meet", level_demonstrated: undefined }), { assistance: "none", activity: act() })).toThrow(/next_step/);
  });
  it("a misconception cannot be present and resolved at once", () => {
    expect(() => validateAssessment(body({ misconceptions: [{ tag: "sign-error", description: "d" }], resolved_misconceptions: ["sign-error"] }), { assistance: "none", activity: act() })).toThrow(/both/);
  });
  it("hints and assistance labels must agree; transfer metadata needs a transfer task", () => {
    expect(() => validateAttempt({ assistance: { level: "none", evidence: "observed", hints: 2 } } as Attempt)).toThrow(/hint/);
    expect(() => validateActivity({ role: "practice", transfer_distance: "far", relations: {} })).toThrow(/transfer_distance/);
  });
});

describe("progress", () => {
  it("ignores superseded assessments", () => {
    const a = act();
    const old = asm(a, 0, { level_demonstrated: "independent_solution" });
    const fix = asm(a, 1, { supersedes: old.id, outcome: "partially_meets", level_demonstrated: "guided_application", next_steps: [{ type: "practice", description: "x" }] });
    const p = only(data([a], [old, fix]));
    expect(p.evidence_count).toBe(1);
    expect(p.level_reached).toBe("guided_application");
  });
  it("closes a misconception only when a later assessment says so", () => {
    const a = act();
    const tagged = asm(a, 0, { outcome: "partially_meets", level_demonstrated: "guided_application", misconceptions: [{ tag: "off-by-one", description: "d" }] });
    expect(only(data([a], [tagged, asm(a, 1)])).unresolved_misconceptions).toEqual(["off-by-one"]);
    expect(only(data([a], [tagged, asm(a, 2, { resolved_misconceptions: ["off-by-one"] })])).unresolved_misconceptions).toEqual([]);
  });
  it("needs two tasks to corroborate, and a delayed unassisted success for retention", () => {
    const a = act(), b = act();
    const one = only(data([a], [asm(a, 0)]));
    expect(one.level_status).toBe("provisional");
    expect(one.retention_confirmed).toBe(false);
    expect(one.suggested_next).toMatch(/at least a day/);
    const sameDay = only(data([a, b], [asm(a, 0), asm(b, 0)]));
    expect(sameDay.level_status).toBe("corroborated");
    expect(sameDay.retention_confirmed).toBe(false);
    expect(only(data([a], [asm(a, 0)], [rev(3, "recalled")])).retention_confirmed).toBe(true);
    expect(only(data([a], [asm(a, 0)], [rev(3, "recalled", "hint")])).retention_confirmed).toBe(false);
  });
  it("supports a mastery claim only with independence, retention, corroboration and no open misconception", () => {
    const a = act(), t = act({ role: "transfer", transfer_distance: "far" });
    const guided = asm(a, 0, { level_demonstrated: "guided_application" });
    const p = only(data([a, t], [guided, asm(t, 3, { level_demonstrated: "transfer" })]));
    expect(p).toMatchObject({ independence_confirmed: true, retention_confirmed: true, mastery_claim_supported: false });
    expect(p.suggested_next).toMatch(/another different full problem/);
    // Two different unaided full problems corroborate it; the transfer task is the unseen variant. Only durability is missing.
    const two = only(data([a, t], [asm(a, 0), asm(t, 3, { level_demonstrated: "transfer" })]));
    expect(two.mastery_claim_supported).toBe(false);
    expect(two.mastery_missing).toEqual(["durable"]);
  });
  it("suggests fading the scaffold and flags unmet prerequisites", () => {
    const c = act({ scaffold: "completion" });
    expect(only(data([c], [asm(c, 0, { level_demonstrated: "guided_application" })])).suggested_next).toMatch(/without the worked steps/);
    const base = { name: "n", prerequisites: [] as string[], importance: "supporting" as const, confusable_with: [], external_refs: [] };
    const p = only(data([act()], [], [], { competencies: { c: { ...base, prerequisites: ["basics"] }, basics: base } }));
    expect(p.blocked_by).toEqual(["basics"]);
    expect(p.suggested_next).toMatch(/prerequisite basics/);
  });
  it("measures calibration from confidence given before feedback", () => {
    const a = act();
    const att = (conf: "low" | "high"): Attempt => ({ id: id("chatt"), self_assessment: { confidence_pct: conf === "high" ? 90 : 30, predicted_outcome: "meets" } }) as unknown as Attempt;
    const hi = att("high"), lo = att("low");
    const fail = asm(a, 0, { attempt_ids: [hi.id], outcome: "does_not_meet", level_demonstrated: undefined, next_steps: [{ type: "practice", description: "x" }] });
    const ok = asm(a, 1, { attempt_ids: [lo.id] });
    expect(only(data([a], [fail, ok], [], { attempts: [hi, lo] })).calibration).toEqual({ rated: 2, overconfident: 1, underconfident: 1, high_confidence_errors: 1, predictions: 2, predictions_matched: 1 });
  });
});

describe("review scheduling (successive relearning)", () => {
  it("advances on unassisted recall, holds when assisted, steps back on partial, resets on forgetting", () => {
    const r = (o: Review["outcome"], a: Review["assistance"] = "none") => ({ outcome: o, assistance: a });
    expect(reviewStep([r("recalled"), r("recalled")])).toBe(2);
    expect(reviewStep([r("recalled"), r("recalled", "hint")])).toBe(1);
    expect(reviewStep([r("recalled"), r("recalled"), r("partial")])).toBe(1);
    expect(reviewStep([r("recalled"), r("forgot")])).toBe(0);
  });
  it("schedules the first check one day after successful work", () => {
    const a = act();
    const q = reviewQueue({ activities: [a], assessments: [asm(a, 0)], reviews: [] }, new Date(day(1)));
    expect(q).toHaveLength(1);
    expect(q[0]!.due_at.slice(0, 10)).toBe(day(1).slice(0, 10));
  });
});

describe("regressions from review", () => {
  it("a worked-example transfer does not confirm independence; transfer needs the transfer level", () => {
    const we = act({ role: "transfer", scaffold: "worked_example" });
    expect(only(data([we], [asm(we, 0, { level_demonstrated: "explanation" })])).independence_confirmed).toBe(false);
    const t = act({ role: "transfer" });
    expect(only(data([t], [asm(t, 0, { level_demonstrated: "independent_solution" })])).independence_confirmed).toBe(false);
  });
  it("retention needs assessed work, ignores future-dated reviews, and lapses after forgetting", () => {
    expect(only(data([act()], [], [rev(0, "recalled"), rev(2, "recalled")])).retention_confirmed).toBe(false);
    const a = act();
    const future = { ...rev(3, "recalled"), created_at: day(0) };
    expect(only(data([a], [asm(a, 0)], [future])).retention_confirmed).toBe(false);
    const p = only(data([a], [asm(a, 0)], [rev(3, "recalled"), rev(10, "forgot")]));
    expect(p.retention_confirmed).toBe(false);
    expect(p.suggested_next).toMatch(/relearn/);
  });
  it("misconceptions are scoped: resolving one on a competency leaves the same tag open elsewhere (bug 9)", () => {
    const ab = act({ competencies: ["a", "b"] }), a = act({ competencies: ["a"] });
    const tagged = asm(ab, 0, { outcome: "partially_meets", level_demonstrated: "guided_application", misconceptions: [{ tag: "m", description: "d" }], next_steps: [{ type: "practice", description: "x" }] });
    const d = data([ab, a], [tagged, asm(a, 1, { resolved_misconceptions: ["m"] })]);
    expect(only(d, "a").unresolved_misconceptions).toEqual([]);
    expect(only(d, "b").unresolved_misconceptions).toEqual(["m"]);
    expect(only(data([ab, a], [tagged, asm(a, 1, { resolved_misconceptions: ["b:m"] })]), "b").unresolved_misconceptions).toEqual([]);
  });
  it("success on a worked example still asks for an unaided full problem before retention", () => {
    const we = act({ scaffold: "worked_example" }), full = act();
    const p = only(data([we, full], [asm(we, 0, { level_demonstrated: "explanation" }), asm(full, 1, { outcome: "partially_meets", assistance: "hint", level_demonstrated: "guided_application", next_steps: [{ type: "practice", description: "x" }] })]));
    expect(p.suggested_next).toMatch(/without hints/);
  });
  it("a later failed assessment resets the review ladder; nothing learned means nothing to review", () => {
    const a = act();
    const fail = asm(a, 5, { outcome: "does_not_meet", level_demonstrated: undefined, next_steps: [{ type: "practice", description: "x" }] });
    const q = reviewQueue({ activities: [a], assessments: [asm(a, 0), fail], reviews: [rev(1, "recalled"), rev(4, "recalled")] }, new Date(day(6)));
    expect(q[0]).toMatchObject({ review_step: 0 });
    expect(reviewQueue({ activities: [a], assessments: [], reviews: [rev(1, "forgot")] }, new Date(day(9)))).toHaveLength(0);
  });
  it("partially met work cannot claim more than guided application; prerequisite cycles are rejected", () => {
    expect(() => validateAssessment(body({ outcome: "partially_meets", next_steps: [{ type: "practice", description: "x" }] }), { assistance: "none", activity: act() })).toThrow(/at most guided_application/);
    expect(() => validatePrerequisites({ x: { prerequisites: ["y"] }, y: { prerequisites: ["x"] } })).toThrow(/cycle/);
    expect(() => validateReview({ outcome: "recalled", assistance: "generated" })).toThrow();
  });
  it("calibration uses the latest conclusive result and includes reviews", () => {
    const a = act();
    const t = { id: id("chatt"), self_assessment: { confidence_pct: 90 } } as unknown as Attempt;
    const fail = asm(a, 0, { attempt_ids: [t.id], outcome: "does_not_meet", level_demonstrated: undefined, next_steps: [{ type: "practice", description: "x" }] });
    const inc = asm(a, 1, { attempt_ids: [t.id], outcome: "inconclusive", level_demonstrated: undefined, dimensions: body().dimensions });
    const r = { ...rev(2, "forgot"), confidence_pct: 90 } as Review;
    expect(only(data([a], [fail, inc], [r], { attempts: [t] })).calibration).toMatchObject({ rated: 2, high_confidence_errors: 2 });
  });
});
