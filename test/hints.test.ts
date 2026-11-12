import { describe, expect, it } from "vitest";
import { checkItem, deriveAssistance, hintsFor, revealKey } from "../src/domain/hints.js";
import { at, hint, item } from "./helpers/fixtures.js";

describe("hint derivation (§8.3)", () => {
  it("raises a declared 'none' to 'hint' after a rung-3 hint, with a warning", () => {
    const d = deriveAssistance("none", 0, [hint(at(0), 3)]);
    expect(d).toMatchObject({ level: "hint", rung: 3, derived_from_hints: true });
    expect(d.warnings.join(" ")).toMatch(/raised/);
  });
  it("treats rung 4 or bottom-out as generated, and never lowers a declaration", () => {
    expect(deriveAssistance("none", 0, [hint(at(0), 4)]).level).toBe("generated");
    expect(deriveAssistance("hint", 1, [], true).level).toBe("generated");
    expect(deriveAssistance("pair_programming", 0, [hint(at(0), 1)]).level).toBe("pair_programming");
    expect(deriveAssistance("none", 0, [])).toMatchObject({ level: "none", rung: 0, derived_from_hints: false, warnings: [] });
  });
  it("collects hints for the same target in the same session since the previous submission", () => {
    const hs = [
      hint(at(0, 1), 2, { session_id: "ses_a", activity_id: "chact_1" }),
      hint(at(0, 2), 3, { session_id: "ses_b", activity_id: "chact_1" }),
      hint(at(0, 3), 1, { session_id: "ses_a", item_id: "itm_1" }),
      hint(at(0, 0), 4, { session_id: "ses_a", activity_id: "chact_1" }),
    ];
    expect(hintsFor(hs, { session_id: "ses_a", activity_id: "chact_1", since: at(0, 0) }).map((h) => h.rung)).toEqual([2]);
    expect(hintsFor(hs, { session_id: "ses_a", item_id: "itm_1" }).map((h) => h.rung)).toEqual([1]);
  });
});

describe("item checks (§8.4)", () => {
  it("grades exact, numeric and choice keys deterministically", () => {
    expect(checkItem(item({ check: { mode: "exact", answer: "Hello  World", normalize: "whitespace" } }), " hello world ").verdict).toBe("correct");
    expect(checkItem(item({ check: { mode: "numeric", answer: 3.14, tolerance: 0.01 } }), "3.145").verdict).toBe("correct");
    expect(checkItem(item({ check: { mode: "numeric", answer: 0, tolerance: 0 } }), "").verdict).toBe("incorrect");
    expect(checkItem(item({ check: { mode: "choice", options: ["a", "b", "c"], correct: [0, 2] } }), "2,0").verdict).toBe("correct");
  });
  it("reports wrong positions for order items, and leaves rubric items to the agent", () => {
    const o = item({ check: { mode: "order", lines: ["a", "b", "c"], distractors: ["x"] } });
    expect(checkItem(o, undefined, [0, 2, 1])).toEqual({ verdict: "incorrect", wrong_positions: [1, 2] });
    expect(checkItem(o, undefined, [0, 1, 2]).verdict).toBe("correct");
    const r = item({ check: { mode: "rubric", key_ideas: ["k"] } });
    expect(checkItem(r, "anything")).toEqual({ agent_only: true });
    expect(revealKey(r)).toEqual({ key_ideas: ["k"] });
  });
});
