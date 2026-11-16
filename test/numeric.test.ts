import { describe, expect, it } from "vitest";
import { checkItem } from "../src/domain/hints.js";
import { parseNumber } from "../src/domain/numeric.js";
import { item } from "./helpers/fixtures.js";

const num = (answer: number, tolerance = 0.001, unit?: string) => item({ check: { mode: "numeric", answer, tolerance, ...(unit ? { unit } : {}) } });

describe("lenient numeric answers", () => {
  it.each([
    ["0.5", 0.5], ["0,5", 0.5], [".5", 0.5], ["1/2", 0.5], ["-3/4", -0.75], ["1 1/2", 1.5], ["−2", -2],
    ["1e-3", 0.001], ["2×10^3", 2000], ["2 x 10^{3}", 2000], ["  42  ", 42],
  ])("reads %s as %d", (raw, value) => {
    expect(parseNumber(raw)?.value).toBeCloseTo(value, 9);
  });
  it("splits a trailing unit and normalizes it", () => {
    expect(parseNumber("9.8 m/s²")).toEqual({ value: 9.8, unit: "m/s^2" });
    expect(parseNumber("50 %")).toEqual({ value: 50, unit: "%" });
  });
  it("rejects text that is not a number", () => {
    for (const raw of ["", "abc", "about 3", "3; drop", "1/0"]) expect(parseNumber(raw)).toBeUndefined();
  });
  it("grades fractions, commas and units against the key", () => {
    expect(checkItem(num(0.5), "1/2").verdict).toBe("correct");
    expect(checkItem(num(0.5), "0,5").verdict).toBe("correct");
    expect(checkItem(num(9.8, 0.05, "m/s^2"), "9.81 m/s²")).toEqual({ verdict: "correct" });
    expect(checkItem(num(9.8, 0.05, "m/s^2"), "9.81")).toEqual({ verdict: "correct", unit_missing: true });
    expect(checkItem(num(9.8, 0.05, "m/s^2"), "9.81 km/h")).toEqual({ verdict: "incorrect", unit_mismatch: true });
    expect(checkItem(num(3), "3 apples").verdict).toBe("correct");
  });
});
