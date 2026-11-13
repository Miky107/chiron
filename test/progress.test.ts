import { beforeEach, describe, expect, it } from "vitest";
import { harness, type Harness } from "./helpers/harness.js";

let h: Harness;
beforeEach(async () => {
  h = await harness();
  await h.data("chiron_competency_upsert", { competencies: [{ id: "c", name: "C" }, { id: "d", name: "D" }] });
});
const learn = async (comp: string, day: number) => { for (const t of [0, 0.01, 0.02]) { h.at(day + t); await h.data("chiron_review_record", { competency: comp, outcome: "recalled" }); } };
const NO_GUILT = /streak|in a row|missed|broke/i;

describe("timeline", () => {
  it("reports weekly facts with sample sizes, counts under n=5 and a delta sentence", async () => {
    await h.data("chiron_goal_set", { title: "g", competencies: ["c", "d"], study_days: ["mon", "wed", "fri"], target_date: "2026-04-01" });
    await learn("c", 0);
    await learn("d", 0);
    h.at(3); await h.data("chiron_review_record", { competency: "c", outcome: "recalled" });
    h.at(4); await h.data("chiron_review_record", { competency: "d", outcome: "forgot" });
    const t = await h.data("chiron_progress", { view: "timeline", weeks: 2 });
    expect(t.weeks).toHaveLength(2);
    const w = t.weeks[0];
    expect(w.first_try_retention).toMatchObject({ k: 1, n: 2, rate: null, text: "1 of 2" });
    expect(w.lapsed).toEqual(["d"]);
    expect(w.study_day_adherence.n).toBeGreaterThan(0);
    expect(t.summary).toMatch(/^Last 7 days: .*1 lapsed \(d\).*first-try retention 1 of 2/);
    expect(t.goals[0]).toMatchObject({ competencies: 2, days_left: 26 });
    expect(JSON.stringify(t)).not.toMatch(/streak|in a row/i);
    expect(t.events.length).toBeGreaterThan(0);
  });
});

describe("resume", () => {
  it("opens neutrally with nothing recorded", async () => {
    const r = await h.data("chiron_resume");
    expect(r.opening).toBe("No study recorded yet.");
    expect(r.since_last.elapsed_days).toBeNull();
  });

  it("after a long absence: neutral line, due count with minutes, triaged plan, stale work apart", async () => {
    await learn("c", 0);
    h.at(0.1);
    const act = (await h.data("chiron_activity_create", { title: "old work", kind: "programming", goal: "g", success_condition: "s", competencies: ["d"] })).activity.id;
    await h.data("chiron_session_start", { host: "x" });
    h.at(23);
    const r = await h.data("chiron_resume");
    expect(r.opening).toMatch(/^Last session was 2[23] days ago\. 1 review is due; a \d+-minute session covers the 1 most at risk\.$/);
    expect(r.since_last).toMatchObject({ due_now: 1, came_due_since: 1, est_review_min: 2 });
    expect(r.since_last.plan_today_min).toBe((await h.data("chiron_plan", { horizon: "today" })).est_min);
    expect(r.next.source).toBe("due_review");
    expect(r.triaged_today).toBeDefined();
    expect(r.stale_activities[0]).toMatchObject({ activity_id: act, target: "d" });
    expect(r.open_sessions[0]).toMatchObject({ interrupted: true });
    expect(JSON.stringify(r)).not.toMatch(NO_GUILT);
  });

  it("says which goal competencies are at risk before the target date", async () => {
    await h.data("chiron_competency_upsert", { competencies: ["e", "f", "g", "h"].map((id) => ({ id, name: id })) });
    await h.data("chiron_goal_set", { title: "exam", competencies: ["c", "d", "e", "f", "g", "h"], target_date: "2026-03-06", daily_budget_min: 20 });
    const r = await h.data("chiron_resume");
    expect(r.coverage.at_risk.length).toBeGreaterThan(0);
    expect(r.coverage.note).toMatch(/not reached by 2026-03-06 at 20 min\/day/);
  });

  it("lists misconceptions per competency and goals with days left", async () => {
    await h.data("chiron_goal_set", { title: "exam", competencies: ["c"], target_date: "2026-03-12" });
    h.at(1);
    await h.data("chiron_review_record", { competency: "c", outcome: "forgot", confidence: 90, misconception_tag: "sign-error" });
    const r = await h.data("chiron_resume");
    expect(r.goals[0]).toMatchObject({ title: "exam", days_left: 9 });
    expect(r.misconceptions).toEqual([{ competency: "c", tags: ["sign-error"] }]);
    expect(r.alternatives.length).toBeLessThanOrEqual(2);
    expect(r.opening).toMatch(/^Last study was today\./);
  });

  it("surfaces a leech with a rebuild line instead of another review", async () => {
    await learn("c", 0);
    h.at(3); await h.data("chiron_review_record", { competency: "c", outcome: "forgot" });
    h.at(4); await h.data("chiron_review_record", { competency: "c", outcome: "recalled" });
    h.at(8); await h.data("chiron_review_record", { competency: "c", outcome: "forgot" });
    h.at(9);
    const r = await h.data("chiron_resume");
    expect(r.leeches).toEqual([expect.objectContaining({ competency: "c", lapses: 2, text: "c keeps slipping; let's rebuild it rather than review it again" })]);
    expect(r.next.source).toBe("reteach");
    expect(JSON.stringify(r)).not.toMatch(NO_GUILT);
  });
});

describe("external refs and prerequisites", () => {
  it("returns each competency's prerequisites and the union of its own and its items' external refs, as given", async () => {
    await h.data("chiron_competency_upsert", { id: "d", name: "D", prerequisites: ["c"], external_refs: [{ system: "ext", id: "d-notes" }] });
    const item = (id: string, refs: unknown[]) => h.data("chiron_item_upsert", { item: { competency: "d", kind: "recall", prompt: `q ${id}`, author: "learner", check: { mode: "exact", answer: "4" }, external_refs: refs } });
    await item("1", [{ system: "ext", id: "card-1", url: "https://example.invalid/1" }, { system: "ext", id: "d-notes" }]);
    await item("2", [{ system: "other", id: "x/y#L3" }]);
    const rows = (await h.data("chiron_progress", {})).competencies;
    const d = rows.find((r: { competency: string }) => r.competency === "d");
    expect(d.prerequisites).toEqual(["c"]);
    expect(d.refs).toEqual([{ system: "ext", id: "d-notes" }, { system: "ext", id: "card-1", url: "https://example.invalid/1" }, { system: "other", id: "x/y#L3" }]);
    expect(rows.find((r: { competency: string }) => r.competency === "c")).toMatchObject({ prerequisites: [], refs: [] });
    for (const id of ["e", "f", "g", "h", "i"]) await h.data("chiron_competency_upsert", { id, name: id });
    const summary = await h.data("chiron_progress", {});
    expect(summary.detail).toBe("summary");
    expect(summary.competencies.find((r: { competency: string }) => r.competency === "d")).toMatchObject({ prerequisites: ["c"], refs: d.refs });
  });
});
