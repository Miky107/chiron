import fs from "node:fs/promises";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { causeCounts, repairs } from "../src/domain/causes.js";
import { difficultyOf, difficultyTargets } from "../src/domain/difficulty.js";
import { trialsOf } from "../src/domain/memory.js";
import { volume } from "../src/domain/practice-volume.js";
import { act, asm, at, attempt, item, now, rev, study } from "./helpers/fixtures.js";
import { assessment, failing, harness, type Harness } from "./helpers/harness.js";

const targetOf = (reviews: ReturnType<typeof rev>[], settings?: Record<string, number>, items = [] as ReturnType<typeof item>[]) => {
  const d = study({ reviews, items, ...(settings ? { settings } : {}) });
  return difficultyTargets(d, trialsOf(d)).get("c");
};

describe("error causes", () => {
  it("counts causes of misses only and names a dominant cause once it recurs", () => {
    const d = study({ reviews: [
      rev(at(0), "forgot", { cause: "recall" }), rev(at(1), "recalled", { cause: "slip" }), rev(at(2), "partial", { cause: "concept" }),
      rev(at(3), "forgot", { cause: "concept" }), rev(at(4), "forgot"),
    ] });
    const s = causeCounts(d).get("c")!;
    expect(s.counts).toEqual({ recall: 1, concept: 2 });
    expect(s.total).toBe(3);
    expect(s.dominant).toBe("concept");
  });
  it("needs a repeat, ignores other, and follows the recent misses", () => {
    expect(causeCounts(study({ reviews: [rev(at(0), "forgot", { cause: "slip" })] })).get("c")!.dominant).toBeUndefined();
    expect(causeCounts(study({ reviews: [rev(at(0), "forgot", { cause: "other" }), rev(at(1), "forgot", { cause: "other" })] })).get("c")!.dominant).toBeUndefined();
    const old = Array.from({ length: 5 }, (_, i) => rev(at(i), "forgot", { cause: "recall" }));
    const recent = Array.from({ length: 10 }, (_, i) => rev(at(10 + i), "forgot", { cause: i < 6 ? "procedure" : "slip" }));
    expect(causeCounts(study({ reviews: [...old, ...recent] })).get("c")!.dominant).toBe("procedure");
  });
  it("counts an assessment's cause once, for the failed competency, and an attempt's cause only when no judge gave one", () => {
    const a = act({ competencies: ["c", "d"] });
    const t1 = attempt(a, at(0), { cause: "slip" });
    const t2 = attempt(a, at(1), { cause: "speed" });
    const d = study({ activities: [a], attempts: [t1, t2], assessments: [asm(a, at(0, 5), { outcome: "does_not_meet", failed_competencies: ["c"], attempt_ids: [t1.id], cause: "concept" })] });
    const m = causeCounts(d);
    expect(m.get("c")!.counts).toEqual({ concept: 1, speed: 1 });
    expect(m.get("d")!.counts).toEqual({ speed: 1 });
  });
  it("fits kinds to causes", () => {
    expect(repairs({ kind: "explain_why" }, "concept")).toBe(true);
    expect(repairs({ kind: "trace" }, "recall")).toBe(false);
    expect(repairs({ kind: "recall", time_limit_s: 30 }, "speed")).toBe(true);
    expect(repairs({ kind: "recall" }, "speed")).toBe(false);
    expect(repairs({ kind: "recall" }, undefined)).toBe(false);
  });
});

describe("difficulty target", () => {
  const ok = (day: number) => rev(at(day), "recalled");
  const bad = (day: number) => rev(at(day), "forgot");
  it("starts at 2, rises after two unaided successes, and a miss in between resets the run", () => {
    expect(targetOf([ok(0)])).toMatchObject({ target: 2, successes: 1 });
    expect(targetOf([ok(0), ok(1)])).toMatchObject({ target: 3, successes: 0, changes: 1 });
    expect(targetOf([ok(0), bad(1), ok(2)])?.target).toBe(2);
  });
  it("falls only after repeated failure, never below 0 or above 4", () => {
    expect(targetOf([bad(0), bad(1)])?.target).toBe(2);
    expect(targetOf([bad(0), bad(1), bad(2)])?.target).toBe(1);
    expect(targetOf([bad(0), bad(1), ok(2), bad(3), bad(4)])?.target).toBe(2);
    expect(targetOf(Array.from({ length: 30 }, (_, i) => bad(i)))?.target).toBe(0);
    expect(targetOf(Array.from({ length: 30 }, (_, i) => ok(i)))?.target).toBe(4);
  });
  it("is parameterised by the settings", () => {
    expect(targetOf([ok(0)], { difficulty_rise_after: 1 })?.target).toBe(3);
    expect(targetOf([bad(0)], { difficulty_fall_after: 1, difficulty_start: 4 })?.target).toBe(3);
    expect(targetOf([ok(0), ok(1)], { difficulty_start: 0 })?.target).toBe(1);
  });
  it("does not count help, slowness, or work on the wrong side of the target", () => {
    expect(targetOf([ok(0), rev(at(1), "recalled", { over_time: true })])).toMatchObject({ target: 2, successes: 0 });
    expect(targetOf([ok(0), rev(at(1), "recalled", { hint_rung: 2 })])).toMatchObject({ target: 2, successes: 0 });
    const easy = item({ id: "itm_easy0000", scaffold: "worked_example" });
    expect(difficultyOf(easy)).toBe(0);
    expect(targetOf([rev(at(0), "recalled", { item_id: easy.id }), rev(at(1), "recalled", { item_id: easy.id })], undefined, [easy])).toMatchObject({ target: 2, successes: 0 });
    const hard = item({ id: "itm_hard0000", transfer_distance: "far" });
    expect(difficultyOf(hard)).toBe(4);
  });
});

describe("practice volume and streak", () => {
  it("splits an ended session's minutes by trials and adds measured time outside sessions", () => {
    const a = act({ competencies: ["c"] });
    const d = study({
      reviews: [rev(at(0, 0), "recalled", { session_id: "chses_00000001" }), rev(at(0, 1), "recalled", { competency: "e", session_id: "chses_00000001" }), rev(at(0, 2), "recalled", { competency: "e", session_id: "chses_00000001" })],
      attempts: [attempt(a, at(1), { elapsed_s: 600 })], activities: [a],
      session_ends: [{ schema: "chiron.session_end/v1", id: "chse_00000001", project_id: "p", session_id: "chses_00000001", ended_at: at(0, 30), minutes: 30, end_reason: "done" } as never],
    });
    const v = volume(d, trialsOf(d), now(1).getTime());
    expect(v.minutes).toEqual({ c: 20, e: 20 });
    expect(v.total_min).toBe(40);
  });
  it("keeps a streak alive through yesterday and drops it after a gap", () => {
    const d = study({ reviews: [0, 1, 2, 5, 6].map((n) => rev(at(n), "recalled")) });
    const t = trialsOf(d);
    expect(volume(d, t, now(6, 60).getTime()).streak).toMatchObject({ current: 2, longest: 3 });
    expect(volume(d, t, now(7, 60).getTime()).streak.current).toBe(2);
    expect(volume(d, t, now(9, 60).getTime()).streak.current).toBe(0);
  });
});

let h: Harness;
beforeEach(async () => {
  h = await harness();
  await h.data("chiron_competency_upsert", { id: "c", name: "C" });
  await h.data("chiron_competency_upsert", { id: "d", name: "D" });
});
const mk = async (competency: string, kind: string, extra: Record<string, unknown> = {}) =>
  (await h.data("chiron_item_upsert", { item: { competency, kind, prompt: `${competency} ${kind} ${JSON.stringify(extra)}`, author: "learner", check: { mode: "exact", answer: "x" }, ...extra } })).item_id as string;

describe("causes, difficulty and standards through the tools", () => {
  it("surfaces a dominant cause in resume and progress and steers the practice set toward it", async () => {
    const plain = await mk("c", "recall");
    const fix = await mk("c", "explain_why");
    const ses = (await h.data("chiron_session_start", {})).session.id;
    for (let i = 0; i < 2; i++) await h.data("chiron_item_check", { item_id: plain, response: "wrong", session_id: ses, cause: "concept" });
    const r = await h.data("chiron_resume");
    expect(r.error_causes).toEqual([expect.objectContaining({ competency: "c", dominant: "concept", total: expect.any(Number) })]);
    const p = await h.data("chiron_progress", { competency: "c" });
    expect(p.competencies[0]).toMatchObject({ error_causes: { dominant: "concept" }, difficulty: { target: expect.any(Number) } });
    expect(p.practice).toMatchObject({ total_min: expect.any(Number) });
    const set = await h.data("chiron_practice_set", { competencies: ["c"], size: 2 });
    expect(set.focus).toEqual([{ competency: "c", cause: "concept" }]);
    expect(set.items[0]).toMatchObject({ item_id: fix, target_cause: "concept" });
    expect(set.items[0]).toHaveProperty("target_difficulty");
  });
  it("rejects an unknown cause", async () => {
    const it = await mk("c", "recall");
    expect(await h.error("chiron_item_check", { item_id: it, response: "x", cause: "laziness" })).toBeTruthy();
  });
  it("carries learner-supplied standards on competencies and goals into resume", async () => {
    await h.data("chiron_competency_upsert", { id: "c", name: "C", standard: { benchmark: "score 80% on the reference set", url: "https://example.org/spec" } });
    await h.data("chiron_goal_set", { title: "g", competencies: ["c"], standard: { benchmark: "pass the external exam" } });
    const r = await h.data("chiron_resume");
    expect(r.standards).toEqual(expect.arrayContaining([
      expect.objectContaining({ scope: "competency", id: "c", benchmark: "score 80% on the reference set", url: "https://example.org/spec" }),
      expect.objectContaining({ scope: "goal", benchmark: "pass the external exam" }),
    ]));
  });
  it("stores the difficulty parameters in the settings", async () => {
    const r = await h.data("chiron_project_settings", { difficulty_rise_after: 3 });
    expect(r.settings.difficulty_rise_after).toBe(3);
  });
});

describe("exam", () => {
  it("mixes competencies from vetted items, writes nothing and carries the rules", async () => {
    for (const c of ["c", "d"]) { await mk(c, "recall", { vetted: true }); await mk(c, "short_answer", { vetted: true }); }
    await mk("c", "definition", { vetted: false });
    const before = JSON.stringify(await h.data("chiron_export", { format: "ndjson" }));
    const e = await h.data("chiron_exam_build", { size: 4 });
    expect(e.items.map((x: { competency: string }) => x.competency)).toEqual(["c", "d", "c", "d"]);
    expect(e.items.every((x: { prompt: string }) => !x.prompt.includes("definition"))).toBe(true);
    expect(e.rules.join(" ")).toMatch(/no hints/);
    expect(e.exam_id).toMatch(/^exam_/);
    expect(JSON.stringify(await h.data("chiron_export", { format: "ndjson" }))).toBe(before);
  });
  it("says so when too few vetted items exist", async () => {
    await mk("c", "recall");
    const e = await h.data("chiron_exam_build", { size: 4 });
    expect(e.note).toMatch(/vetted/);
  });
});

describe("teach-back items", () => {
  it("are accepted as an item kind with a rubric check", async () => {
    const id = await mk("c", "teach_back", { check: { mode: "rubric", key_ideas: ["names the invariant"] } });
    expect(id).toBeTruthy();
  });
});

describe("overview", () => {
  it("lists every registered project with due reviews and the next step, read-only", async () => {
    expect((await h.data("chiron_overview")).projects).toEqual([]);
    await h.data("chiron_project_register", { project_root: h.dir, alias: "mine" });
    await mk("c", "recall");
    const ses = (await h.data("chiron_session_start", {})).session.id;
    await h.data("chiron_review_record", { competency: "c", session_id: ses, outcome: "recalled" });
    const before = JSON.stringify(await h.data("chiron_export", { format: "ndjson" }));
    const r = await h.data("chiron_overview");
    expect(r.projects_total).toBe(1);
    expect(r.projects[0]).toMatchObject({ alias: "mine", due_now: expect.any(Number), next: expect.anything() });
    expect(JSON.stringify(await h.data("chiron_export", { format: "ndjson" }))).toBe(before);
  });
  it("reports a project that cannot be read with its error instead of failing", async () => {
    await h.data("chiron_project_register", { project_root: h.dir, alias: "mine" });
    await fs.rm(path.join(h.dir, ".chiron"), { recursive: true });
    const r = await h.data("chiron_overview");
    expect(r.projects).toEqual([expect.objectContaining({ alias: "mine", error: expect.any(String) })]);
  });
});
