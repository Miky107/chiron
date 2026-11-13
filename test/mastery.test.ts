import { describe, expect, it } from "vitest";
import { mastery, MASTERY_CONDITIONS, misconceptionState, unseenVariant, variantGap } from "../src/domain/mastery.js";
import type { MemoryState, Trial } from "../src/domain/memory.js";
import { act, asm, at, item, rev } from "./helpers/fixtures.js";

let k = 0;
const trial = (day: number, item_id: string | undefined, over: Partial<Trial> = {}): Trial => ({
  unit: "c", competency: "c", t: Date.parse(at(day)), day: at(day).slice(0, 10), session: `ses_${day}`, source: "review", id: `r${++k}`,
  ...(item_id ? { item_id } : {}), grade: 3, correct: true, unaided: true, eligible: true, full_problem: true, counted: true, ...over,
});
const state = (over: Partial<MemoryState> = {}): MemoryState => ({
  unit: "c", competency: "c", kind: "competency", status: "durable", lapsed: false, first_tries: 4, lapses: 0, relearn_days: 0, retained: true, durable: true,
  requeue_sessions: [], desired_retention: 0.9, deadline_capped: false, trials: 6, implicit_credits: 0, ...over,
});

describe("unseen variant (§10, condition 3)", () => {
  const same = item({ family: "f1" });
  const other = item({ family: "f2" });
  const unvetted = item({ family: "f3", vetted: false });
  const near = item({ transfer_distance: "near" });
  const map = new Map([same, other, unvetted, near].map((i) => [i.id, i]));
  it("needs a vetted new item from another family or at transfer distance, plus a second success on another day", () => {
    expect(unseenVariant("c", [trial(0, same.id), trial(5, other.id)], map, new Map())).toBe(true);
    expect(unseenVariant("c", [trial(5, near.id)], map, new Map())).toBe(false);
    expect(unseenVariant("c", [trial(0, same.id), trial(5, near.id)], map, new Map())).toBe(true);
  });
  it("never counts an unvetted item", () => {
    expect(unseenVariant("c", [trial(0, same.id), trial(5, unvetted.id)], map, new Map())).toBe(false);
  });
  it("does not count the same item twice or an aided success", () => {
    expect(unseenVariant("c", [trial(0, same.id), trial(5, same.id)], map, new Map())).toBe(false);
    expect(unseenVariant("c", [trial(0, same.id), trial(5, other.id, { unaided: false })], map, new Map())).toBe(false);
  });
  it("counts an assessed transfer activity", () => {
    const a = act({ role: "transfer" });
    const ts = [trial(0, undefined), trial(5, undefined, { source: "assessment", activity_id: a.id })];
    expect(unseenVariant("c", ts, new Map(), new Map([[a.id, a]]))).toBe(true);
  });
});

describe("mastery (§10)", () => {
  const items = new Map([item({ family: "f1" }), item({ family: "f2" })].map((i) => [i.id, i]));
  const [i1, i2] = [...items.keys()];
  const base = { competency: "c", independent: true, corroborating: 2, open_misconceptions: [], trials: [trial(0, i1), trial(5, i2)], items, activities: new Map() };
  it("is mastered only when every condition holds", () => {
    expect(mastery({ ...base, state: state() })).toEqual({ status: "mastered", mastery_missing: [], mastery_claim_supported: true });
  });
  it("lists exactly the failing conditions, in canonical order", () => {
    const m = mastery({ ...base, state: state({ durable: false, status: "retained", lapsed: true }), corroborating: 1, open_misconceptions: ["x"], trials: [] });
    expect(m.mastery_missing).toEqual(MASTERY_CONDITIONS.filter((c) => c !== "independent"));
    expect(m.status).toBe("retained");
    expect(mastery({ ...base, state: state(), independent: false }).mastery_missing).toEqual(["independent"]);
  });
  it("reports independent when durable and independent but short of the rest", () => {
    expect(mastery({ ...base, state: state(), corroborating: 0 }).status).toBe("independent");
  });
});

describe("scoped misconceptions (bug 9)", () => {
  it("opens per competency, closes only on a matching key, and records review tags", () => {
    const a = act({ competencies: ["a", "b"] });
    const s = misconceptionState(
      [asm(a, at(0), { outcome: "does_not_meet", misconceptions: [{ tag: "m", description: "d" }] } as never), asm(a, at(1), { resolved_misconceptions: ["a:m"] })],
      [a], [rev(at(2), "forgot", { competency: "a", misconception_tag: "n" })],
    );
    expect(s.open.get("a")).toEqual(["n"]);
    expect(s.open.get("b")).toEqual(["m"]);
    expect(s.known.has("b:m")).toBe(true);
  });
});

describe("variant gap (§10.4)", () => {
  it("asks for more variants, surfaces and a compare_cases item", () => {
    expect(variantGap("c", [item()])).toHaveLength(3);
    expect(variantGap("c", [item({ surface: ["x"] }), item({ surface: ["y"] }), item({ kind: "compare_cases" })])).toEqual([]);
  });
});
