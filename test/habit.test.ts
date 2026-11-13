import { describe, expect, it } from "vitest";
import { memoryStates, trialsOf } from "../src/domain/memory.js";
import { timeline } from "../src/domain/timeline.js";
import { at, goal, now, rev, study } from "./helpers/fixtures.js";
import { harness } from "./helpers/harness.js";

const tl = (d: ReturnType<typeof study>, day: number) => {
  const trials = trialsOf(d);
  return timeline(d, trials, memoryStates(d, { now: now(day) }, trials), now(day));
};

describe("habit signals (§14.1)", () => {
  it("infers study days from the last 4 weeks when no goal names them", () => {
    // Day 0 is a Monday: the learner studies on Mondays and Wednesdays, then skips the Wednesday of the last week.
    const days = [0, 2, 7, 9, 14, 16, 21];
    const d = study({ competencies: { c: { name: "c", prerequisites: [], importance: "core", confusable_with: [], external_refs: [] } }, reviews: days.map((x) => rev(at(x), "recalled")) });
    const w = tl(d, 23.5).weeks[0]!;
    expect(w.study_days).toEqual({ days: ["mon", "wed"], source: "inferred" });
    expect(w.study_day_adherence).toMatchObject({ k: 1, n: 2 });
  });

  it("keeps adherence null with too little history to infer from, and prefers the goal's study days", () => {
    const d = study({ reviews: [rev(at(0), "recalled")] });
    expect(tl(d, 1).weeks[0]!.study_day_adherence).toBeNull();
    const g = study({ reviews: [rev(at(0), "recalled")], goals: [goal({ study_days: ["mon"] })] });
    expect(tl(g, 1).weeks[0]!.study_days).toEqual({ days: ["mon"], source: "goal" });
  });

  it("writes the week-over-week delta as words, not a bare number in brackets", () => {
    const d = study({ reviews: [rev(at(0), "recalled")] });
    const s = tl(d, 1).summary;
    expect(s).toMatch(/0 competencies retained \(same as last week\)/);
    expect(s).not.toMatch(/\(0\)/);
    expect(s).not.toMatch(/\([+-]?\d+\)/);
  });

  it("records the plan's budget as the session's planned minutes when none is given", async () => {
    const h = await harness();
    await h.data("chiron_competency_upsert", { competencies: [{ id: "c", name: "C" }] });
    await h.data("chiron_goal_set", { title: "g", competencies: ["c"], daily_budget_min: 25 });
    const s = await h.data("chiron_session_start", { host: "x" });
    expect(s.session.planned_min).toBe(25);
    const t = await h.data("chiron_progress", { view: "timeline" });
    expect(t.weeks[0].planned_minutes).toBe(25);
  });
});
