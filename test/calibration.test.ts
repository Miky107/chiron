import { describe, expect, it } from "vitest";
import { calibrationReport, pendingFollowups, requireMisconception } from "../src/domain/calibration.js";
import { memoryStates, trialsOf } from "../src/domain/memory.js";
import { at, now, rev, study } from "./helpers/fixtures.js";

const run = (reviews: ReturnType<typeof rev>[], day: number) => {
  const d = study({ reviews });
  const trials = trialsOf(d);
  const states = memoryStates(d, { now: now(day) }, trials);
  return { trials, states };
};

describe("calibration (§11.2)", () => {
  it("returns a null Brier and a note below 10 rated tries", () => {
    const { trials } = run([0, 1, 2].map((d) => rev(at(d), "recalled", { confidence_pct: 90 })), 3);
    const r = calibrationReport(trials, now(3));
    expect(r.n).toBe(3);
    expect(r.brier).toBeNull();
    expect(r.note).toMatch(/at least 10/);
  });
  it("scores and bins rated first tries; bins add up to n", () => {
    const confs = [10, 30, 50, 70, 90, 100, 95, 85, 15, 55, 65];
    const reviews = confs.map((c, i) => rev(at(i), c >= 50 ? "recalled" : "forgot", { confidence_pct: c, competency: `c${i % 3}` }));
    const { trials } = run(reviews, 12);
    const r = calibrationReport(trials, now(12));
    expect(r.n).toBe(11);
    expect(r.curve.reduce((s, b) => s + b.n, 0)).toBe(r.n);
    expect(r.brier).toBeGreaterThan(0);
    expect(r.brier).toBeLessThan(0.25);
    expect(r.curve[4]).toMatchObject({ bin: "80-100", n: 4, accuracy: 1 });
  });
  it("ignores same-day retries", () => {
    const { trials } = run([rev(at(0), "forgot", { confidence_pct: 90 }), rev(at(0, 10), "recalled", { confidence_pct: 90 })], 0);
    expect(calibrationReport(trials, now(0)).n).toBe(1);
  });
});

describe("hypercorrection (§11.1)", () => {
  it("requires a misconception or a reason for a confident failure", () => {
    expect(() => requireMisconception(90, true, false, undefined)).toThrow(expect.objectContaining({ code: "MISCONCEPTION_REQUIRED" }));
    expect(() => requireMisconception(90, true, true, undefined)).not.toThrow();
    expect(() => requireMisconception(90, true, false, "misread the prompt")).not.toThrow();
    expect(() => requireMisconception(50, true, false, undefined)).not.toThrow();
  });
  it("schedules a soon retest, then a later one on a different variant", () => {
    const err = rev(at(0), "forgot", { confidence_pct: 90, item_id: "itm_a" });
    let r = run([err], 0);
    const [soon] = pendingFollowups(r.trials, r.states);
    expect(soon).toMatchObject({ step: "soon", error_id: err.id });
    expect(Date.parse(soon!.due_at) - Date.parse(at(0))).toBeLessThanOrEqual(2 * 86_400_000);
    r = run([err, rev(at(2), "recalled", { item_id: "itm_a" })], 2);
    expect(pendingFollowups(r.trials, r.states)).toMatchObject([{ step: "later", different_variant: true }]);
    r = run([err, rev(at(2), "recalled", { item_id: "itm_a" }), rev(at(7), "recalled", { item_id: "itm_b" })], 7);
    expect(pendingFollowups(r.trials, r.states)).toEqual([]);
    expect(calibrationReport(r.trials, now(7)).high_confidence_errors).toEqual({ total: 1, corrected_on_followup: 1 });
  });
});
