import * as fs from "node:fs/promises";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { memoryStates, statesAt, trialsOf } from "../src/domain/memory.js";
import { plan } from "../src/domain/planner.js";
import { progress } from "../src/domain/progress.js";
import { loadState } from "../src/storage/load.js";
import { clearDerived, derivedViews } from "../src/storage/memo.js";
import { loadProject } from "../src/storage/project.js";
import type { Ctx } from "../src/storage/records.js";
import { loadStudy } from "../src/storage/study.js";
import { stringifyYaml } from "../src/storage/yaml.js";
import { acquire, act, asm, at, attempt, now, rev, study } from "./helpers/fixtures.js";
import { harness } from "./helpers/harness.js";

// §15.2: derived views are memoized per index generation within a process, and never change a result.

async function project(n: number) {
  const h = await harness("2026-02-20T10:00:00.000Z");
  await h.data("chiron_competency_upsert", { competencies: [{ id: "c0", name: "C0" }, { id: "c1", name: "C1" }, { id: "c2", name: "C2" }] });
  const ctx: Ctx = { rt: h.rt, project: await loadProject(h.dir) };
  const write = (r: { id: string }) => fs.writeFile(path.join(h.dir, ".chiron", "reviews", `${r.id}.yaml`), stringifyYaml(r));
  for (let i = 0; i < n; i++) await write(rev(at(Math.floor(i / 3), i % 60), i % 4 ? "recalled" : "forgot", { project_id: ctx.project.meta.id, competency: `c${i % 3}` }));
  return { h, ctx, write };
}
/** What an uncached computation returns for the same data and `now`. */
function fresh(d: Parameters<typeof trialsOf>[0], t: Date) {
  const trials = trialsOf(d);
  const states = memoryStates(d, { now: t }, trials);
  return { states, progress: progress(d, undefined, { now: t, trials, states }) };
}

describe("memoized derived views (§15.2)", () => {
  it("statesAt equals a full replay at the other moment", () => {
    const d = study({ competencies: { c: { id: "c", name: "C", prerequisites: [], importance: "core" } as never }, reviews: [...acquire(0), rev(at(3), "recalled"), rev(at(9), "forgot")] });
    const early = memoryStates(d, { now: now(10) });
    for (const t of [now(10, 1), now(40), now(2)]) expect(statesAt(early, t)).toEqual(memoryStates(d, { now: t }));
    expect(early.get("c")!.r_now).toBe(memoryStates(d, { now: now(10) }).get("c")!.r_now); // input untouched
  });

  it("serves the same values as an uncached computation, at any now, and reuses the replay", async () => {
    const { h, ctx } = await project(60);
    clearDerived();
    const { d } = await loadStudy(ctx);
    const t1 = h.rt.clock.now();
    const a = derivedViews(d, t1);
    expect(a.states).toEqual(fresh(d, t1).states);
    expect(a.progress).toEqual(fresh(d, t1).progress);
    const { d: again } = await loadStudy(ctx); // a new load of an unchanged project hits the memo
    const b = derivedViews(again, t1);
    expect(b.trials).toBe(a.trials);
    const t2 = new Date(t1.getTime() + 37 * 86_400_000 + 12_345);
    const c = derivedViews(again, t2);
    expect(c.trials).toBe(a.trials);
    expect(c.states).toEqual(fresh(again, t2).states);
    expect(c.progress).toEqual(fresh(again, t2).progress);
    expect(plan(again, { now: t2, horizon: "today" }, c)).toEqual(plan(again, { now: t2, horizon: "today" }));
    expect(plan(again, { now: t2, horizon: "week" }, c)).toEqual(plan(again, { now: t2, horizon: "week" }));
  });

  it("hands out read-only views: callers get their own containers, and shared state objects are frozen", async () => {
    const { h, ctx } = await project(9);
    const { d } = await loadStudy(ctx);
    const a = derivedViews(d, h.rt.clock.now());
    a.states.delete("c0");
    a.progress.pop();
    const b = derivedViews(d, h.rt.clock.now());
    expect(b.states.has("c0")).toBe(true);
    expect(b.progress).toHaveLength(3);
    expect(() => { (b.states.get("c0") as { status: string }).status = "durable"; }).toThrow(TypeError);
    expect(Object.isFrozen(d.reviews[0])).toBe(true); // decoded records are shared across loads as well
  });

  it("recomputes after a record is added, and after the competencies or settings change", async () => {
    const { h, ctx, write } = await project(12);
    const t = h.rt.clock.now();
    const before = derivedViews((await loadStudy(ctx)).d, t);
    await write(rev(at(20), "forgot", { project_id: ctx.project.meta.id, competency: "c2" }));
    const { d } = await loadStudy(ctx);
    const after = derivedViews(d, t);
    expect(after.trials).not.toBe(before.trials);
    expect(after.trials).toHaveLength(before.trials.length + 1);
    expect(after.states).toEqual(fresh(d, t).states);

    await h.data("chiron_competency_upsert", { competencies: [{ id: "c3", name: "C3" }] });
    const { d: more } = await loadStudy(ctx);
    expect(derivedViews(more, t).states.has("c3")).toBe(true);
  });

  it("tags a load by the records it returned: stable while nothing changes, new on every read of a record kept uncached", async () => {
    const { ctx, write } = await project(6);
    const first = (await loadState(ctx)).index_tag;
    expect(first).toMatch(/^[a-z_,]+\|\d+:/);
    expect((await loadState(ctx)).index_tag).toBe(first);
    expect((await loadState(ctx, ["review"])).index_tag).not.toBe(first); // other kinds, other set
    await write(rev(at(1), "recalled", { project_id: ctx.project.meta.id, competency: "c0" }));
    const second = (await loadState(ctx)).index_tag;
    expect(second).not.toBe(first);
    // A corrupt file is reported, not returned: the record set, and so the tag, stay the same.
    const bad = rev(at(2), "recalled", { project_id: ctx.project.meta.id, competency: "c1", x_extra: 1 } as never);
    await fs.writeFile(path.join(ctx.project.root, ".chiron", "reviews", `${bad.id}.yaml`), stringifyYaml(bad));
    const withBad = await loadState(ctx);
    expect(withBad.problems).toHaveLength(1);
    expect(withBad.index_tag).toBe(second);
    // A record holding a value JSON cannot keep (an infinite metric) is parsed on every read, so each load is a new record set.
    const a = act({ project_id: ctx.project.meta.id, competencies: ["c0"], created_at: at(3) });
    const t = attempt(a, at(3, 10), { project_id: ctx.project.meta.id, self_assessment: { confidence_pct: 60 } } as never);
    const check = { id: "k1", kind: "benchmark", description: "d", status: "passed", executed_by: "tool", environment: { backend: "local", metrics: { ratio: Infinity } } };
    const s = asm(a, at(3, 20), { project_id: ctx.project.meta.id, attempt_ids: [t.id], checks: [check] } as never);
    for (const [dir, r] of [["activities", a], ["attempts", t], ["assessments", s]] as const) await fs.writeFile(path.join(ctx.project.root, ".chiron", dir, `${r.id}.yaml`), stringifyYaml(r));
    const odd = await loadState(ctx);
    expect(odd.problems).toHaveLength(1);
    expect(odd.assessments.map((x) => x.id)).toContain(s.id);
    expect(odd.index_tag).not.toBe((await loadState(ctx)).index_tag);
  });
});
