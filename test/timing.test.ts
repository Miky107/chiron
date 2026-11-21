import { beforeEach, describe, expect, it } from "vitest";
import { AGAIN, EASY, GOOD, HARD } from "../src/domain/fsrs.js";
import { assessmentGrade, reviewGrade, trialsOf } from "../src/domain/memory.js";
import { isOverTime, limitOf, slowCap } from "../src/domain/timing.js";
import { act, asm, at, attempt, rev, study } from "./helpers/fixtures.js";
import { harness, type Harness } from "./helpers/harness.js";

describe("timing rule (domain/timing.ts)", () => {
  it("is over time only with a measurement and a limit, strictly past it", () => {
    expect(isOverTime(61, 60)).toBe(true);
    expect(isOverTime(60, 60)).toBe(false);
    expect(isOverTime(500, undefined)).toBe(false);
    expect(isOverTime(undefined, 60)).toBe(false);
    expect(limitOf(undefined, 30, 60)).toBe(30);
  });
  it("only lowers Good and Easy to Hard", () => {
    expect([AGAIN, HARD, GOOD, EASY].map((g) => slowCap(g, true))).toEqual([AGAIN, HARD, HARD, HARD]);
    expect([AGAIN, HARD, GOOD, EASY].map((g) => slowCap(g, false))).toEqual([AGAIN, HARD, GOOD, EASY]);
  });
  it("grades a slow recall Hard, a slow assessment Hard, and a slow miss no lower than before", () => {
    expect(reviewGrade(rev(at(0), "recalled", { over_time: true }))).toBe(HARD);
    expect(reviewGrade(rev(at(0), "recalled", { over_time: true, easy_accepted: true, confidence_pct: 95 }))).toBe(HARD);
    expect(reviewGrade(rev(at(0), "forgot", { over_time: true }))).toBe(AGAIN);
    const a = act();
    expect(assessmentGrade(asm(a, at(0)), 0, false, true)).toBe(HARD);
    expect(assessmentGrade(asm(a, at(0)), 0, false)).toBe(GOOD);
  });
  it("marks the trial slow and reads an attempt's over_time through its assessment", () => {
    const a = act();
    const at1 = attempt(a, at(0), { over_time: true });
    const d = study({ activities: [a], attempts: [at1], assessments: [asm(a, at(0, 5), { attempt_ids: [at1.id] })], reviews: [rev(at(1), "recalled", { over_time: true })] });
    const t = trialsOf(d);
    expect(t.map((x) => [x.grade, x.slow])).toEqual([[HARD, true], [HARD, true]]);
  });
});

let h: Harness;
beforeEach(async () => {
  h = await harness();
  await h.data("chiron_competency_upsert", { id: "c", name: "C" });
});

describe("timed practice through the tools", () => {
  it("records over_time from an item limit and grades a correct answer Hard", async () => {
    const it = (await h.data("chiron_item_upsert", { item: { competency: "c", kind: "recall", prompt: "2+2", author: "learner", check: { mode: "numeric", answer: 4 }, time_limit_s: 10 } })).item_id as string;
    const ses = (await h.data("chiron_session_start", {})).session.id;
    const slow = await h.data("chiron_item_check", { item_id: it, response: "4", session_id: ses, elapsed_s: 25 });
    expect(slow.review.outcome).toBe("recalled");
    const rv = JSON.stringify(await h.data("chiron_export", { format: "ndjson" }));
    expect(rv).toMatch(/over_time\\?":true/);
    expect(rv).toMatch(/time_limit_s\\?":10/);
    expect(rv).toMatch(/latency_s\\?":25/);
    const fast = await h.data("chiron_review_record", { competency: "c", item_id: it, session_id: ses, outcome: "recalled", latency_s: 4 });
    expect(fast.grade).toBe(GOOD);
    const late = await h.data("chiron_review_record", { competency: "c", item_id: it, session_id: ses, outcome: "recalled", latency_s: 40, accept_easy: true, confidence: 95 });
    expect(late.grade).toBe(HARD);
    expect(late.warnings.join(" ")).toMatch(/time limit/);
  });
  it("takes the limit from the activity and flags an over-time attempt", async () => {
    const a = (await h.data("chiron_activity_create", { title: "t", kind: "math", goal: "g", success_condition: "s", competencies: ["c"], time_limit_s: 60 })).activity.id as string;
    const r = await h.data("chiron_attempt_record", { activity_id: a, type: "solution", summary: "s", fidelity: "summary", assistance_level: "none", assistance_evidence: "observed", elapsed_s: 90, self_confidence: 60 });
    expect(r.attempt).toMatchObject({ elapsed_s: 90, time_limit_s: 60, over_time: true });
    const ok = await h.data("chiron_attempt_record", { activity_id: a, type: "solution", summary: "s2", fidelity: "summary", assistance_level: "none", assistance_evidence: "observed", elapsed_s: 30, self_confidence: 60 });
    expect(ok.attempt).toMatchObject({ over_time: false });
  });
  it("leaves untimed work untouched", async () => {
    const r = await h.data("chiron_review_record", { competency: "c", outcome: "recalled", latency_s: 9999 });
    expect(r.grade).toBe(GOOD);
    expect(r.review.over_time).toBeUndefined();
  });
});
