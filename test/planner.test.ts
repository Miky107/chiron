import { describe, expect, it } from "vitest";
import { confusableGroups, interleave } from "../src/domain/interleave.js";
import { memoryStates, trialsOf } from "../src/domain/memory.js";
import { plan, RULES } from "../src/domain/planner.js";
import type { Competency } from "../src/domain/schema.js";
import { acquire, act, asm, at, attempt, goal, item, now, rev, study } from "./helpers/fixtures.js";

const comp = (over: Partial<Competency> = {}): Competency => ({ name: "n", prerequisites: [], importance: "core", confusable_with: [], external_refs: [], ...over });
const three = { a: comp(), b: comp({ prerequisites: ["a"] }), c: comp({ prerequisites: ["b"] }) };
const allEntries = (p: ReturnType<typeof plan>) => p.blocks.flatMap((b) => b.entries);

describe("planner: today (§7, §20.3)", () => {
  it("with a goal, 3 competencies and no history: prequestion, new in prerequisite order, closing retrieval, within budget", () => {
    const d = study({ competencies: three, goals: [goal({ competencies: ["a", "b", "c"], daily_budget_min: 30 })] });
    const p = plan(d, { now: now(0), horizon: "today" });
    expect(p.blocks[0]!.kind).toBe("opening_retrieval");
    expect(p.blocks[0]!.entries[0]!.reason).toMatch(/prequestion/);
    expect(p.blocks.at(-1)!.kind).toBe("closing_retrieval");
    const news = p.blocks.find((b) => b.kind === "new")!.entries;
    expect(news.map((e) => e.target)).toEqual(["a"]);
    expect(p.deferred.map((x) => [x.target, x.deferred_reason])).toEqual([["b", "blocked"], ["c", "blocked"]]);
    expect(p.est_min).toBeLessThanOrEqual(p.budget_min);
    for (const e of allEntries(p)) { expect(RULES).toContain(e.rule); expect(e.reason.length).toBeGreaterThan(0); }
  });
  it("does not repeat the prequestion, labels the bookends as their own rules and says why time is left", () => {
    const d = study({ competencies: three, goals: [goal({ competencies: ["a", "b", "c"], daily_budget_min: 60 })] });
    const p = plan(d, { now: now(0), horizon: "today" });
    expect(p.blocks[0]!.entries[0]!.rule).toBe("prequestion");
    expect(p.blocks.find((b) => b.kind === "new")!.entries[0]!.reason).not.toMatch(/start with a prequestion/);
    expect(p.blocks.at(-1)!.entries[0]!.rule).toBe("free_recall");
    expect(p.notes.join(" ")).toMatch(/of 60 min planned: 2 unit\(s\) wait for prerequisites/);
  });
  it("forecasts a prerequisite chain across the week instead of stopping at its first link", () => {
    const d = study({ competencies: three, goals: [goal({ competencies: ["a", "b", "c"], daily_budget_min: 30 })] });
    const w = plan(d, { now: now(0), horizon: "week" });
    expect(w.days!.flatMap((x) => x.new)).toEqual(["a", "b", "c"]);
    expect(w.days!.findIndex((x) => x.new.includes("b"))).toBeGreaterThan(w.days!.findIndex((x) => x.new.includes("a")));
  });
  it("reads study days in the learner's timezone", () => {
    // 2026-01-06T06:00Z is Tuesday in UTC but Monday evening in Los Angeles.
    const d = study({ competencies: three, settings: { timezone: "America/Los_Angeles" } as never, goals: [goal({ competencies: ["a"], study_days: ["mon"] })] });
    const w = plan(d, { now: now(0, 20 * 60), horizon: "week" });
    expect(w.days![0]).toMatchObject({ date: "2026-01-05", study_day: true });
    expect(w.days![1]!.study_day).toBe(false);
  });
  it("is deterministic for the same data and time", () => {
    const d = study({ competencies: three, goals: [goal({ competencies: ["a", "b", "c"] })] });
    expect(plan(d, { now: now(0), horizon: "today" })).toEqual(plan(d, { now: now(0), horizon: "today" }));
  });
  it("puts due reviews before open activities (bug 4) and introduces new material only when the gate allows", () => {
    const a = act({ competencies: ["x"], created_at: at(9) });
    const d = study({ competencies: { c: comp(), x: comp() }, reviews: acquire(0), activities: [a], attempts: [attempt(a, at(9, 5))] });
    const p = plan(d, { now: now(10), horizon: "next" });
    expect(p.blocks[0]!.entries[0]).toMatchObject({ rule: "due_review", target: "c" });
    expect(p.blocks[1]!.entries.map((e) => e.rule)).toContain("open_activity");
  });
  it("requeues a unit failed earlier in the same session", () => {
    const d = study({ competencies: { c: comp() }, reviews: [...acquire(0), rev(at(5), "forgot", { session_id: "ses_x" })] });
    const p = plan(d, { now: now(5, 10), horizon: "next", session_id: "ses_x" });
    expect(p.blocks[0]!.entries[0]).toMatchObject({ rule: "requeue", target: "c" });
  });
  it("lists a stale open activity as deferred instead of planning it", () => {
    const a = act({ competencies: ["c"], created_at: at(0) });
    const p = plan(study({ competencies: { c: comp() }, activities: [a] }), { now: now(30), horizon: "today" });
    expect(p.deferred).toContainEqual(expect.objectContaining({ rule: "open_activity", deferred_reason: "stale" }));
  });
  it("pauses new material when first-try success is below the band", () => {
    const reviews = ["p", "q", "r", "s", "t", "u"].flatMap((c, i) => [rev(at(i), "forgot", { competency: c })]);
    const comps = Object.fromEntries(["p", "q", "r", "s", "t", "u", "z"].map((c) => [c, comp()]));
    const p = plan(study({ competencies: comps, reviews, goals: [goal({ competencies: ["z"] })] }), { now: now(6, 600), horizon: "today" });
    expect(p.band.state).toBe("low");
    expect(p.deferred).toContainEqual(expect.objectContaining({ target: "z", deferred_reason: "band" }));
    expect(p.notes.join(" ")).toMatch(/70%/);
  });
  it("triages a backlog: new material waits, low-priority reviews carry over with a neutral note", () => {
    const names = Array.from({ length: 15 }, (_, i) => `k${i}`);
    const comps = Object.fromEntries([...names, "fresh"].map((c) => [c, comp()]));
    const reviews = names.flatMap((c) => acquire(0, c, `ses_${c}`));
    const p = plan(study({ competencies: comps, reviews, goals: [goal({ competencies: ["fresh"], daily_budget_min: 10 })] }), { now: now(40), horizon: "today" });
    expect(p.deferred).toContainEqual(expect.objectContaining({ target: "fresh", deferred_reason: "backlog" }));
    expect(p.deferred.filter((x) => x.rule === "due_review").length).toBeGreaterThan(0);
    expect(p.notes.join(" ")).toMatch(/carried to tomorrow/);
    expect(p.est_min).toBeLessThanOrEqual(10);
    // The reason states the cause; the teaching step is kept apart.
    const fresh = p.deferred.find((x) => x.target === "fresh")!;
    expect(fresh.reason).toMatch(/due reviews \(\d+ min\) exceed today's 10 min budget/);
    expect(fresh.step).toMatch(/prequestion/);
    expect(p.deferred.find((x) => x.rule === "due_review")!.reason).toMatch(/does not fit today's 10 min budget, carried to tomorrow/);
  });
  it("names the look-alikes of a deferred review, and puts core new units before optional ones", () => {
    const names = Array.from({ length: 15 }, (_, i) => `k${i}`);
    const comps = Object.fromEntries(names.map((c) => [c, comp({ confusable_with: c === "k0" ? ["k1"] : [] })]));
    const reviews = names.flatMap((c) => acquire(0, c, `ses_${c}`));
    const p = plan(study({ competencies: comps, reviews }), { now: now(40), horizon: "today", budget_min: 7 });
    const pair = p.deferred.filter((x) => x.rule === "due_review" && /look-alikes/.test(x.reason));
    expect(pair.length).toBeGreaterThan(0);
    const order = plan(study({ competencies: { a: comp({ importance: "optional" }), b: comp() }, goals: [goal({ competencies: ["a", "b"], daily_budget_min: 60 })] }), { now: now(0), horizon: "week" });
    expect(order.days!.flatMap((x) => x.new)).toEqual(["b", "a"]);
    expect(order.days![0]!.reason).toMatch(/new: b, a/);
  });
  it("plans a hypercorrection follow-up for a confident error", () => {
    const d = study({ competencies: { c: comp() }, reviews: [...acquire(0), rev(at(3), "forgot", { confidence_pct: 95, misconception_tag: "m" })] });
    const p = plan(d, { now: now(5), horizon: "next" });
    expect(p.blocks[0]!.entries[0]).toMatchObject({ rule: "hypercorrect", target: "c" });
  });
  it("prefers a vetted item for a due review and shows its prompt", () => {
    const it1 = item({ competency: "c", prompt: "What is c?" });
    const p = plan(study({ competencies: { c: comp() }, reviews: acquire(0), items: [it1] }), { now: now(10), horizon: "next" });
    expect(p.blocks[0]!.entries[0]).toMatchObject({ item_id: it1.id, prompt_preview: "What is c?", est_min: 1.5 });
  });
  it("fits a new unit into a 20-minute day: the bookends are the gate's 5 minutes, not counted twice", () => {
    const p = plan(study({ competencies: { a: comp() }, goals: [goal({ competencies: ["a"], daily_budget_min: 20 })] }), { now: now(0), horizon: "today" });
    expect(p.blocks.find((b) => b.kind === "new")?.entries.map((e) => e.target)).toEqual(["a"]);
    expect(p.est_min).toBe(17);
  });
  it("keeps room for the day's first new unit before any ladder step", () => {
    const a = act({ competencies: ["a"], created_at: at(0) });
    const t = attempt(a, at(0, 10));
    const d = study({ competencies: { a: comp(), b: comp() }, activities: [a], attempts: [t], assessments: [asm(a, at(0, 12), { attempt_ids: [t.id] })], goals: [goal({ competencies: ["a", "b"], daily_budget_min: 20 })] });
    const p = plan(d, { now: now(1), horizon: "today" });
    expect(allEntries(p).map((e) => e.rule)).toContain("new");
    expect(p.deferred).toContainEqual(expect.objectContaining({ rule: "ladder", target: "a", deferred_reason: "budget" }));
    expect(plan(d, { now: now(1), horizon: "today", budget_min: 40 }).blocks.some((b) => b.entries.some((e) => e.rule === "ladder"))).toBe(true);
  });
  it("starts no more units before a target date than the last two days can retrieve", () => {
    const names = Array.from({ length: 20 }, (_, i) => `k${String(i).padStart(2, "0")}`);
    const comps = Object.fromEntries(names.map((c) => [c, comp()]));
    const reviews = names.slice(0, 14).flatMap((c) => acquire(13, c, `ses_${c}`)); // nothing due yet: no backlog
    const g = goal({ competencies: names, daily_budget_min: 20, target_date: at(60).slice(0, 10) });
    const p = plan(study({ competencies: comps, reviews, goals: [g] }), { now: now(14), horizon: "today" });
    expect(allEntries(p).some((e) => e.rule === "new")).toBe(false);
    expect(p.deferred).toContainEqual(expect.objectContaining({ rule: "new", target: "k14", deferred_reason: "budget" }));
    expect(p.notes.join(" ")).toMatch(/14 units are started; .* about 14/);
    const after = plan(study({ competencies: comps, reviews, goals: [{ ...g, target_date: undefined } as typeof g] }), { now: now(14), horizon: "today" });
    expect(after.notes.join(" ")).not.toMatch(/units are started/);
  });
});

describe("planner: week (§7.8)", () => {
  it("forecasts 7 days, honours study days and keeps the last days before the target for retrieval", () => {
    const g = goal({ competencies: ["a", "b", "c"], study_days: ["mon", "wed", "fri"], target_date: at(4).slice(0, 10), daily_budget_min: 30 });
    const p = plan(study({ competencies: three, goals: [g] }), { now: now(0), horizon: "week" });
    expect(p.days).toHaveLength(7);
    expect(p.days!.map((x) => x.study_day)).toEqual([true, false, true, false, true, false, false]);
    expect(p.days![2]!.note).toMatch(/retrieval only/);
    expect(p.days![0]!.new).toEqual(["a"]);
  });
  it("applies the coverage gate of today: no forecast new unit the exam window could not retrieve, until the target passes", () => {
    const names = Array.from({ length: 20 }, (_, i) => `k${String(i).padStart(2, "0")}`);
    const comps = Object.fromEntries(names.map((c) => [c, comp()]));
    const reviews = names.slice(0, 12).flatMap((c) => acquire(13, c, `ses_${c}`)); // 12 started; the window holds 14
    const g = goal({ competencies: names, daily_budget_min: 20, target_date: at(60).slice(0, 10) });
    const d = study({ competencies: comps, reviews, goals: [g] });
    const w = plan(d, { now: now(14), horizon: "week" });
    expect(w.days!.flatMap((x) => x.new)).toEqual(["k12", "k13"]);
    expect(w.notes.join(" ")).toMatch(/14 units are started; .* about 14/);
    // A target inside the week: the gate lifts once it has passed.
    const soon = plan(study({ competencies: comps, reviews, goals: [{ ...g, target_date: at(17).slice(0, 10) }] }), { now: now(14), horizon: "week" });
    const before = soon.days!.filter((x) => x.date < at(17).slice(0, 10)).flatMap((x) => x.new);
    expect(before.length).toBeLessThanOrEqual(2);
    expect(soon.days!.filter((x) => x.date >= at(17).slice(0, 10)).flatMap((x) => x.new).length).toBeGreaterThan(0);
    const open = plan(study({ competencies: comps, reviews, goals: [{ ...g, target_date: undefined } as typeof g] }), { now: now(14), horizon: "week" });
    expect(open.days!.flatMap((x) => x.new).length).toBeGreaterThan(2);
    expect(open.notes.join(" ")).not.toMatch(/units are started/);
  });
});

describe("planner: coverage, short days and ranking (§7.3)", () => {
  const names = ["a", "b", "c", "d", "e", "f", "g", "h"];
  const comps = Object.fromEntries(names.map((n) => [n, comp()]));
  it("lists goal competencies the forecast does not introduce before the target, with the extra minutes that fix it", () => {
    const g = goal({ competencies: names, daily_budget_min: 20, target_date: at(6).slice(0, 10) });
    const d = study({ competencies: comps, goals: [g] });
    const p = plan(d, { now: now(0), horizon: "today" });
    expect(p.coverage!.at_risk.length).toBeGreaterThan(0);
    expect(p.coverage!.at_risk[0]!.reason).toMatch(/no room|cannot retrieve/);
    expect(p.coverage!.note).toMatch(/^at risk: .* not reached by 2026-01-11 at 20 min\/day; \+\d+ min\/day/);
    expect(p.notes.join(" ")).toContain(p.coverage!.note);
    const fixed = plan(d, { now: now(0), horizon: "today", budget_min: 20 + p.coverage!.extra_min_per_day! });
    expect(fixed.coverage).toBeUndefined();
    expect(plan(d, { now: now(0), horizon: "week" }).coverage).toEqual(p.coverage);
    const open = study({ competencies: comps, goals: [{ ...g, target_date: undefined } as typeof g] });
    expect(plan(open, { now: now(0), horizon: "today" }).coverage).toBeUndefined();
  });
  it("starts part 1 of a new unit when only 6 to 11 minutes are free, and continues it next day as a ladder step", () => {
    const d = study({ competencies: { a: comp() }, goals: [goal({ competencies: ["a"], daily_budget_min: 15 })] });
    const p = plan(d, { now: now(0), horizon: "today" });
    const e = p.blocks.find((b) => b.kind === "new")!.entries[0]!;
    expect(e).toMatchObject({ rule: "new", target: "a", part: 1, est_min: 6 });
    expect(e.reason).toMatch(/^new \(part 1\)/);
    expect(p.est_min).toBe(11);
    expect(plan(d, { now: now(0), horizon: "today", budget_min: 10 }).deferred).toContainEqual(expect.objectContaining({ target: "a", deferred_reason: "budget" }));
    const next = plan({ ...d, reviews: [rev(at(0), "recalled", { competency: "a" })] }, { now: now(1), horizon: "today" });
    expect(allEntries(next)).toContainEqual(expect.objectContaining({ rule: "ladder", target: "a", reason: expect.stringMatching(/^part 2: a completion problem/) }));
    const w = plan(d, { now: now(0), horizon: "week" });
    expect(w.days![0]!.new).toEqual(["a (part 1)"]);
    expect(w.days![1]!.reason).toMatch(/part 2 of a/);
  });
  it("asks for 2 item variants at acquisition when the unit has no item bank, so reviews can interleave (§7.5)", () => {
    const g = goal({ competencies: ["a"], daily_budget_min: 30 });
    const bare = plan(study({ competencies: { a: comp() }, goals: [g] }), { now: now(0), horizon: "today" });
    expect(allEntries(bare).find((e) => e.rule === "new")!.reason).toMatch(/write 2 variants with chiron_item_upsert/);
    const items = [item({ competency: "a" }), item({ competency: "a", kind: "short_answer" })];
    const banked = plan(study({ competencies: { a: comp() }, goals: [g], items }), { now: now(0), horizon: "today" });
    expect(allEntries(banked).find((e) => e.rule === "new")!.reason).not.toMatch(/variants/);
  });
  it("ranks unstarted goal competencies by importance and how much builds on them", () => {
    const cs = { x: comp(), y: comp({ importance: "supporting" }), z1: comp({ prerequisites: ["y"] }), z2: comp({ prerequisites: ["y"] }), z3: comp({ prerequisites: ["y"] }) };
    const p = plan(study({ competencies: cs, goals: [goal({ competencies: Object.keys(cs), daily_budget_min: 20 })] }), { now: now(0), horizon: "today" });
    expect(p.blocks.find((b) => b.kind === "new")!.entries[0]!.target).toBe("y");
  });
});

describe("interleaving (§7.5)", () => {
  const comps = { a: comp({ confusable_with: ["b"] }), b: comp(), c: comp() };
  it("groups confusables symmetrically and from method mix-ups", () => {
    const g = confusableGroups(comps, [rev(at(0), "forgot", { competency: "c", method_chosen: "a" } as never)]);
    expect([...g.get("b")!].sort()).toEqual(["a", "b", "c"]);
  });
  it("blocks units acquired less than a day ago, interleaves known ones with a method-id step", () => {
    const d = study({ competencies: comps, reviews: [...acquire(0, "a"), ...acquire(0, "b")] });
    const st = memoryStates(d, { now: now(0, 30) }, trialsOf(d));
    const es = [{ competency: "a" }, { competency: "a" }, { competency: "b" }];
    expect(interleave(es, confusableGroups(comps), st, now(0, 30)).mode).toBe("blocked");
    const later = memoryStates(d, { now: now(3) }, trialsOf(d));
    const r = interleave(es, confusableGroups(comps), later, now(3));
    expect(r.mode).toBe("interleaved");
    expect(r.entries.map((e) => e.competency)).toEqual(["a", "b", "a"]);
    expect(r.entries.every((e) => e.method_id_step)).toBe(true);
  });
});
