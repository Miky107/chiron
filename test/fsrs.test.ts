import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_MODEL as M,
  DEFAULT_W,
  type Grade,
  initialDifficulty,
  initialStability,
  intervalRaw,
  nextDifficulty,
  nextIntervalDays,
  nextStability,
  retrievability,
  review,
  shortTermStability,
} from "../src/domain/fsrs.js";

// Vectors generated with the py-fsrs 6.3.2 reference Scheduler (default parameters, fuzzing off).
interface Vector {
  D: number;
  S: number;
  elapsed_days: number;
  grade: Grade;
  desired_retention: number;
  R: number;
  next_D: number;
  next_S: number;
  short_term_S: number;
  init_S: number;
  init_D: number;
  interval_raw: number;
}
const fixture = JSON.parse(readFileSync(new URL("./fixtures/fsrs-vectors.json", import.meta.url), "utf8")) as {
  parameters: number[];
  vectors: Vector[];
};
const close = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThan(1e-6);

describe("FSRS-6 against reference vectors", () => {
  it("uses the reference default parameters", () => {
    expect([...DEFAULT_W]).toEqual(fixture.parameters);
    expect(fixture.vectors.length).toBeGreaterThanOrEqual(50);
  });

  it.each(fixture.vectors.map((v, i) => [i, v] as const))("vector %i", (_i, v) => {
    close(retrievability(M, v.elapsed_days, v.S), v.R);
    close(nextDifficulty(M, v.D, v.grade), v.next_D);
    close(nextStability(M, v.D, v.S, v.R, v.grade), v.next_S);
    close(shortTermStability(M, v.S, v.grade), v.short_term_S);
    close(initialStability(M, v.grade), v.init_S);
    close(initialDifficulty(M, v.grade), v.init_D);
    close(intervalRaw(M, v.S, v.desired_retention), v.interval_raw);
  });
});

describe("FSRS-6 invariants", () => {
  it("retrievability is 0.9 at t = S and decreases with time", () => {
    for (const s of [0.5, 3, 40, 300]) {
      close(retrievability(M, s, s), 0.9);
      expect(retrievability(M, s * 2, s)).toBeLessThan(retrievability(M, s, s));
    }
  });

  it("interval at r = 0.9 equals stability", () => {
    for (const s of [1, 10, 100]) close(intervalRaw(M, s, 0.9), s);
  });

  it("successful recall never lowers stability; a lapse never raises it", () => {
    for (let i = 0; i < 400; i++) {
      const d = 1 + ((i * 7) % 90) / 10;
      const s = 0.1 + ((i * 13) % 500);
      const t = (i * 17) % 400;
      for (const g of [2, 3, 4] as Grade[]) expect(review(M, { d, s }, t, g).s).toBeGreaterThanOrEqual(s - 1e-9);
      expect(review(M, { d, s }, t, 1).s).toBeLessThanOrEqual(s);
      expect(nextDifficulty(M, d, 1)).toBeGreaterThanOrEqual(1);
      expect(nextDifficulty(M, d, 4)).toBeLessThanOrEqual(10);
    }
  });

  it("fuzzed intervals are deterministic, bounded and capped", () => {
    const a = nextIntervalDays(M, 50, 0.9, "chact_x:2026-11-12");
    expect(nextIntervalDays(M, 50, 0.9, "chact_x:2026-11-12")).toBe(a);
    expect(a).toBeGreaterThanOrEqual(47);
    expect(a).toBeLessThanOrEqual(53);
    expect(nextIntervalDays(M, 5000, 0.9, "s")).toBe(365);
    expect(nextIntervalDays(M, 5000, 0.9, "s", 20)).toBe(20);
    expect(nextIntervalDays(M, 0.01, 0.9, "s")).toBe(1);
  });
});
