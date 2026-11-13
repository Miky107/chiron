import { describe, expect, it } from "vitest";
import { memoryStates } from "../src/domain/memory.js";
import { plan } from "../src/domain/planner.js";
import type { Competency } from "../src/domain/schema.js";
import { acquire, act, asm, at, goal, now, rev, study } from "./helpers/fixtures.js";

const comp = (over: Partial<Competency> = {}): Competency => ({ name: "n", prerequisites: [], importance: "core", confusable_with: [], external_refs: [], ...over });
const entries = (p: ReturnType<typeof plan>) => p.blocks.flatMap((b) => b.entries);

describe("leeches (§9.5)", () => {
  it("flags a unit after 2 lapses within 14 days, and pauses its reviews for a re-teach step", () => {
    const reviews = [...acquire(0), rev(at(3), "forgot"), rev(at(3, 10), "recalled"), rev(at(5), "recalled"), rev(at(9), "forgot")];
    const d = study({ competencies: { c: comp({ confusable_with: ["k"] }), k: comp() }, reviews });
    const s = memoryStates(d, { now: now(10) }).get("c")!;
    expect(s.lapses).toBe(2);
    expect(s.leech_since).toBe(at(9));
    const es = entries(plan(d, { now: now(10), horizon: "today" }));
    expect(es.some((e) => e.target === "c" && e.rule === "due_review")).toBe(false);
    const r = es.find((e) => e.rule === "reteach")!;
    expect(r).toMatchObject({ target: "c" });
    expect(r.reason).toMatch(/keeps slipping/);
    expect(r.reason).toMatch(/worked example/);
    expect(r.reason).toMatch(/compare_cases against k/);
  });

  it("in the two days before a target date, retrieves a leech instead of rebuilding it", () => {
    const reviews = [...acquire(0), rev(at(3), "forgot"), rev(at(4), "recalled"), rev(at(9), "forgot")];
    const d = study({ competencies: { c: comp() }, reviews, goals: [goal({ competencies: ["c"], target_date: at(12).slice(0, 10) })] });
    const es = entries(plan(d, { now: now(10, 600), horizon: "today" }));
    expect(es.some((e) => e.rule === "reteach")).toBe(false);
    expect(es).toContainEqual(expect.objectContaining({ rule: "due_review", target: "c" }));
  });

  it("does not flag 2 lapses far apart, but does flag the third", () => {
    const two = [...acquire(0), rev(at(3), "forgot"), rev(at(4), "recalled"), rev(at(30), "forgot")];
    expect(memoryStates(study({ competencies: { c: comp() }, reviews: two }), { now: now(31) }).get("c")!.leech_since).toBeUndefined();
    const three = [...two, rev(at(31), "recalled"), rev(at(60), "forgot")];
    expect(memoryStates(study({ competencies: { c: comp() }, reviews: three }), { now: now(61) }).get("c")!.leech_since).toBe(at(60));
  });

  it("clears once a re-teach activity is assessed as meeting the goal", () => {
    const a = act({ competencies: ["c"], scaffold: "worked_example", created_at: at(10) });
    const reviews = [...acquire(0), rev(at(3), "forgot"), rev(at(4), "recalled"), rev(at(9), "forgot")];
    const d = study({ competencies: { c: comp() }, reviews, activities: [a], assessments: [asm(a, at(10, 30))] });
    const s = memoryStates(d, { now: now(11) }).get("c")!;
    expect(s.leech_since).toBeUndefined();
    expect(entries(plan(d, { now: now(20), horizon: "today" })).some((e) => e.rule === "reteach")).toBe(false);
  });
});
