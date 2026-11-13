import { describe, expect, it } from "vitest";
import type { Trial } from "../src/domain/memory.js";
import { calibration, retentionVerdict } from "../src/domain/outcomes.js";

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
