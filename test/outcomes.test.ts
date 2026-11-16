import { describe, expect, it } from "vitest";
import { memoryStates, trialsOf, type Trial } from "../src/domain/memory.js";
import { modelCalibration as calibration, leeches, retentionVerdict, transfer } from "../src/domain/outcomes.js";
import { acquire, act, asm, at, item, now, rev, study, T0 } from "./helpers/fixtures.js";
import { harness } from "./helpers/harness.js";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 2, 30, 12);
/** A counted trial `daysAgo` before NOW with a predicted recall and an outcome. */
const trial = (daysAgo: number, r_pred: number, correct: boolean, i = 0): Trial => ({
  unit: "c", competency: "c", t: NOW - daysAgo * DAY, day: "x", session: "s", source: "review", id: `chrev_${String(i).padStart(8, "0")}`,
  grade: correct ? 3 : 1, correct, unaided: true, eligible: true, full_problem: true, counted: true, r_pred,
});

describe("retention verdict against the target", () => {
  it("is too_few under 20 first tries, whatever the rate", () => {
    expect(retentionVerdict(0, 19, 0.9)).toBe("too_few");
    expect(retentionVerdict(19, 19, 0.9)).toBe("too_few");
  });
  it("from 20 first tries, below or above only when the Wilson bound (z=1) clears target ± 0.05", () => {
    expect(retentionVerdict(18, 20, 0.9)).toBe("on_target");
    expect(retentionVerdict(19, 20, 0.9)).toBe("on_target");
    expect(retentionVerdict(20, 20, 0.9)).toBe("above");
    expect(retentionVerdict(20, 20, 0.8)).toBe("above");
    expect(retentionVerdict(14, 20, 0.9)).toBe("below");
    expect(retentionVerdict(16, 20, 0.9)).toBe("on_target");
  });
});

describe("binned calibration over four weeks", () => {
  it("is null under 50 trials with a prediction", () => {
    expect(calibration(Array.from({ length: 49 }, (_, i) => trial(1, 0.9, true, i)), NOW)).toBeNull();
  });
  it("bins predictions by tenths, ignores trials older than 28 days, and weighs the RMSE by bin size", () => {
    const set: Trial[] = [];
    let i = 0;
    // 30 trials predicted 0.85, 24 recalled (0.8); 20 predicted 0.95, 20 recalled (1.0); 10 old ones that must not count.
    for (let k = 0; k < 30; k++) set.push(trial(2, 0.85, k < 24, i++));
    for (let k = 0; k < 20; k++) set.push(trial(3, 0.95, true, i++));
    for (let k = 0; k < 10; k++) set.push(trial(29, 0.15, true, i++));
    const c = calibration(set, NOW)!;
    expect(c.bins).toEqual([
      { bin: "0.8-0.9", n: 30, predicted: 0.85, observed: 0.8 },
      { bin: "0.9-1.0", n: 20, predicted: 0.95, observed: 1 },
    ]);
    expect(c.rmse_bins).toBeCloseTo(Math.sqrt((30 * 0.05 ** 2 + 20 * 0.05 ** 2) / 50), 3);
  });
});

describe("transfer with its denominator", () => {
  it("counts near, far and probe tries once each, as counts under 5 and as a rate from 5", () => {
    const near = item({ transfer_distance: "near" }), far = item({ transfer_distance: "far" }), own = item({ transfer_distance: "far", schedule: "own" }), same = item();
    const reviews = [
      ...[0, 1, 2, 3, 4].map((d) => rev(at(d), d < 4 ? "recalled" : "forgot", { item_id: near.id })),
      rev(at(5), "recalled", { item_id: far.id }), rev(at(6), "forgot", { item_id: own.id }),
      rev(at(7), "recalled", { item_id: same.id, transfer_probe: true }), rev(at(8), "recalled", { item_id: same.id }),
    ];
    const t = transfer(trialsOf(study({ items: [near, far, own, same], reviews })), T0 - 1, T0 + 9 * DAY);
    expect(t.near).toMatchObject({ k: 4, n: 5, rate: 0.8 });
    expect(t.far).toMatchObject({ k: 1, n: 2, rate: null, text: "1 of 2" });
    expect(t.probes).toMatchObject({ k: 1, n: 1, rate: null, text: "1 of 1" });
    expect(t.all).toMatchObject({ k: 6, n: 8, rate: 0.75 });
  });
});

describe("leeches opened or cleared in the window", () => {
  const a = act();
  const reviews = [...acquire(0), rev(at(3), "forgot"), rev(at(3, 10), "recalled"), rev(at(5), "recalled"), rev(at(9), "forgot")];
  it("lists an open leech with its lapses, and as new when it became one in the window", () => {
    const d = study({ activities: [a], reviews });
    const trials = trialsOf(d);
    const states = memoryStates(d, { now: now(10) }, trials);
    expect(leeches(d, trials, states, T0 + 7 * DAY, T0 + 10 * DAY)).toEqual({ open: [{ competency: "c", since: at(9), lapses: 2 }], new: ["c"], cleared: [] });
    expect(leeches(d, trials, states, T0 + 9.5 * DAY, T0 + 10 * DAY).new).toEqual([]);
  });
  it("lists a leech cleared by a met re-teach assessment in the window", () => {
    const d = study({ activities: [a], reviews, assessments: [asm(a, at(11))] });
    const trials = trialsOf(d);
    const states = memoryStates(d, { now: now(12) }, trials);
    expect(leeches(d, trials, states, T0 + 10 * DAY, T0 + 12 * DAY)).toEqual({ open: [], new: [], cleared: ["c"] });
  });
});

describe("chiron_progress view=outcomes", () => {
  const names = ["a", "b", "c", "d", "e", "f", "g", "h"];
  async function project(target: string) {
    const h = await harness();
    await h.data("chiron_competency_upsert", { competencies: names.map((id) => ({ id, name: id.toUpperCase() })) });
    const g = (await h.data("chiron_goal_set", { title: "exam", competencies: names, daily_budget_min: 20, target_date: target })).goal.id as string;
    for (const t of [0, 0.01, 0.02]) { h.at(t); await h.data("chiron_review_record", { competency: "a", outcome: "recalled" }); }
    h.at(3); await h.data("chiron_review_record", { competency: "a", outcome: "recalled" });
    h.at(3.5);
    return { h, g };
  }

  it("reports retention, transfer, effort, leeches and goals, with no verdict on a handful of tries", async () => {
    const { h } = await project("2026-03-08");
    const o = await h.data("chiron_progress", { view: "outcomes" });
    expect(o).toMatchObject({ view: "outcomes", retention: { observed: { k: 1, n: 1, rate: null }, verdict: "too_few", calibration_4w: null, target: 0.9 } });
    expect(o.retention.predicted).toBeGreaterThan(0.5);
    expect(o.transfer.all.text).toBe("none yet");
    expect(o.effort).toEqual({ minutes: null, planned_minutes: 0, newly_retained: 1, min_per_retained: null, passive_dominant_sessions: 0 });
    expect(o.leeches).toEqual({ open: [], new: [], cleared: [] });
    expect(o.summary).toMatch(/first-try retention 1 of 1/);
    expect(JSON.stringify(o)).not.toMatch(/streak|in a row|\bpoints\b|\bXP\b/i);
  });

  it("calls a goal on track exactly when the week forecast puts nothing at risk", async () => {
    const seen: boolean[] = [];
    for (const target of ["2026-03-08", "2026-06-30"]) {
      const { h, g } = await project(target);
      const goal = (await h.data("chiron_progress", { view: "outcomes" })).goals.find((x: { id: string }) => x.id === g);
      const cov = (await h.data("chiron_plan", { horizon: "week", goal_id: g })).coverage;
      expect(goal.on_track).toBe(!cov);
      expect(goal.at_risk).toBe(cov?.at_risk.length ?? 0);
      expect(goal.extra_min_per_day).toBe(cov?.extra_min_per_day ?? null);
      seen.push(goal.on_track);
    }
    expect(seen).toEqual([false, true]);
  });
});
