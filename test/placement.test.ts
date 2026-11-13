import { describe, expect, it } from "vitest";
import { memoryStates, trialsOf } from "../src/domain/memory.js";
import { plan } from "../src/domain/planner.js";
import type { Competency } from "../src/domain/schema.js";
import { timeline } from "../src/domain/timeline.js";
import { act, asm, at, goal, now, rev, study } from "./helpers/fixtures.js";

const comp = (prerequisites: string[] = []): Competency => ({ name: "n", prerequisites, importance: "core", confusable_with: [], external_refs: [] });
// a ← b ← c: c needs b, which needs a.
const chain = { a: comp(), b: comp(["a"]), c: comp(["b"]) };
const entries = (p: ReturnType<typeof plan>) => p.blocks.flatMap((b) => b.entries);

describe("diagnostic placement (§9.8)", () => {
  it("places the untried ancestors of a unit passed on an unaided full-problem diagnostic, due the next day", () => {
    const dg = act({ competencies: ["c"], role: "diagnostic" });
    const d = study({ competencies: chain, activities: [dg], assessments: [asm(dg, at(0, 10))], goals: [goal({ competencies: ["c"] })] });
    const st = memoryStates(d, { now: now(0, 60) });
    expect(st.get("c")).toMatchObject({ status: "acquired" });
    expect(st.get("c")!.placed_at).toBeUndefined();
    for (const u of ["a", "b"]) {
      expect(st.get(u)).toMatchObject({ status: "acquired", placed_at: at(0, 10), first_tries: 0 });
      expect(Date.parse(st.get(u)!.due_at!)).toBe(Date.parse(at(1, 10)));
    }
    // No new-material slot for placed units; the next day they come up as due reviews.
    expect(entries(plan(d, { now: now(0, 60), horizon: "today" })).some((e) => ["a", "b"].includes(e.target) && (e.rule === "new" || e.rule === "prerequisite" || e.rule === "ladder"))).toBe(false);
    const next = entries(plan(d, { now: now(1, 60), horizon: "today" }));
    expect(next.filter((e) => e.rule === "due_review").map((e) => e.target).sort()).toEqual(["a", "b"]);
  });

  it("does not place from a practice task, an aided diagnostic, or over an ancestor that already has trials", () => {
    const pr = act({ competencies: ["c"] });
    expect(memoryStates(study({ competencies: chain, activities: [pr], assessments: [asm(pr, at(0))] }), { now: now(1) }).get("a")!.status).toBe("not_started");
    const dg = act({ competencies: ["c"], role: "diagnostic" });
    expect(memoryStates(study({ competencies: chain, activities: [dg], assessments: [asm(dg, at(0), { assistance: "hint" })] }), { now: now(1) }).get("a")!.status).toBe("not_started");
    const tried = study({ competencies: chain, activities: [dg], assessments: [asm(dg, at(0, 10))], reviews: [rev(at(0), "forgot", { competency: "b" })] });
    const st = memoryStates(tried, { now: now(1) });
    expect(st.get("b")!.placed_at).toBeUndefined();
    expect(st.get("a")!.placed_at).toBe(at(0, 10));
  });

  it("undoes a placement whose first check fails, without counting a lapse", () => {
    const dg = act({ competencies: ["c"], role: "diagnostic" });
    const d = study({ competencies: chain, activities: [dg], assessments: [asm(dg, at(0, 10))], reviews: [rev(at(1, 10), "forgot", { competency: "a" })] });
    const a = memoryStates(d, { now: now(2) }).get("a")!;
    expect(a).toMatchObject({ status: "learning", lapses: 0 });
    expect(a.placed_at).toBeUndefined();
    expect(a.leech_since).toBeUndefined();
  });

  it("walks down after a failed diagnostic: the unit waits while its untried prerequisites are diagnosed first", () => {
    const dg = act({ competencies: ["c"], role: "diagnostic" });
    const d = study({ competencies: chain, activities: [dg], assessments: [asm(dg, at(0, 10), { outcome: "does_not_meet" })], goals: [goal({ competencies: ["c"] })] });
    const p = plan(d, { now: now(1), horizon: "today" });
    expect(p.deferred).toContainEqual(expect.objectContaining({ target: "c", deferred_reason: "blocked", reason: expect.stringMatching(/diagnostic was not met/) }));
    expect(entries(p).some((e) => e.target === "c")).toBe(false);
    const probe = entries(p).find((e) => e.target === "b" && e.rule !== "prequestion")!;
    expect(probe.reason).toMatch(/unaided diagnostic first \(the diagnostic of c was not met/);
    expect(p.deferred).toContainEqual(expect.objectContaining({ target: "a", reason: "waits for the diagnostic of b" }));
  });

  it("reports placed units apart from acquired ones in the goal status", () => {
    const dg = act({ competencies: ["c"], role: "diagnostic" });
    const d = study({ competencies: chain, activities: [dg], assessments: [asm(dg, at(0, 10))], goals: [goal({ competencies: ["a", "b", "c"] })] });
    const trials = trialsOf(d);
    const g = timeline(d, trials, memoryStates(d, { now: now(0, 60) }, trials), now(0, 60)).goals[0]!;
    expect(g.by_status).toEqual({ acquired: 1, placed: 2 });
    expect(g.placed).toEqual(["a", "b"]);
  });
});
