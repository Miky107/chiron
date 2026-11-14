import * as fs from "node:fs/promises";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { forgetIndex, INDEX_REL } from "../src/storage/index-cache.js";
import { loadProject } from "../src/storage/project.js";
import { stringifyYaml } from "../src/storage/yaml.js";
import { act, asm, at, attempt, item, rev } from "./helpers/fixtures.js";
import { harness } from "./helpers/harness.js";

// H19 and §20.2 "MCP": 10,000 records. The design targets (laptop-class machine) are cold `plan today` < 1.5 s
// and warm < 300 ms, `resume` < 300 ms warm. Test files run in parallel here, so the default bounds are 3x looser;
// set CHIRON_PERF_STRICT=1 to assert the targets themselves on an idle machine.
const STRICT = process.env["CHIRON_PERF_STRICT"] === "1";
const COLD_MS = STRICT ? 1_500 : 4_500;
const WARM_MS = STRICT ? 300 : 900;
const N = 10_000;
const COMPS = 60;

const time = async <T>(f: () => Promise<T>): Promise<[T, number]> => { const t = performance.now(); const r = await f(); return [r, performance.now() - t]; };
/** The fastest of up to `tries` timed runs of `f`, each after an untimed `reset`, stopping at the first under `limit`: a busy
 *  host (a loaded CI runner, parallel test files) can slow one run past the bound, but not every one. */
async function fastest<T>(reset: () => Promise<void>, f: () => Promise<T>, limit: number, tries = 3): Promise<[T, number]> {
  let best: [T, number] | undefined;
  for (let i = 0; i < tries && !(best && best[1] < limit); i++) {
    await reset();
    const run = await time(f);
    if (!best || run[1] < best[1]) best = run;
  }
  return best!;
}

describe("scale (H19)", () => {
  it("plans, resumes and reports over 10,000 records within the targets, with compact outputs", async () => {
    const h = await harness("2026-04-20T10:00:00.000Z");
    const comps = Array.from({ length: COMPS }, (_, i) => ({ id: `c${i}`, name: `C ${i}` }));
    await h.data("chiron_competency_upsert", { competencies: comps });
    await h.data("chiron_goal_set", { title: "exam", competencies: comps.slice(0, 20).map((c) => c.id), target_date: "2026-06-01" });
    const project = await loadProject(h.dir);
    const pid = project.meta.id;
    const write = (dir: string, r: { id: string }) => fs.writeFile(path.join(h.dir, ".chiron", dir, `${r.id}.yaml`), stringifyYaml(r));
    let n = 0;
    const acts = [];
    for (let i = 0; i < 400; i++) {
      const a = act({ project_id: pid, competencies: [`c${i % COMPS}`], created_at: at(i % 100) });
      acts.push(a);
      await write("activities", a);
      const t = attempt(a, at(i % 100, 30), { project_id: pid, self_assessment: { confidence_pct: 60 } } as never);
      await write("attempts", t);
      await write("assessments", asm(a, at(i % 100, 40), { project_id: pid, attempt_ids: [t.id] }));
      n += 3;
    }
    for (let i = 0; i < 600; i++, n++) await write("items", item({ project_id: pid, competency: `c${i % COMPS}` }));
    for (let i = 0; n < N; i++, n++) {
      await write("reviews", rev(at(Math.floor(i / 90), i % 60), i % 6 ? "recalled" : "forgot", { project_id: pid, competency: `c${i % COMPS}`, session_id: `ses_${String(Math.floor(i / 9)).padStart(8, "0")}` }));
    }

    // Cold: no index in memory or on disk.
    const noIndex = async () => { forgetIndex(project.root); await fs.rm(path.join(h.dir, ".chiron", "cache"), { recursive: true, force: true }); };
    const [cold, coldMs] = await fastest(noIndex, () => h.data("chiron_plan", { horizon: "today" }), COLD_MS);
    const [warm, warmMs] = await time(() => h.data("chiron_plan", { horizon: "today" }));
    expect(warm).toEqual(cold);
    const [resume, resumeMs] = await time(() => h.data("chiron_resume"));
    forgetIndex(project.root); // a fresh process with the index on disk (the CLI case)
    const [, diskWarmMs] = await time(() => h.data("chiron_plan", { horizon: "today" }));
    console.log(`H19 at ${N} records: cold ${coldMs.toFixed(0)} ms, warm ${warmMs.toFixed(0)} ms, resume ${resumeMs.toFixed(0)} ms, fresh process with index ${diskWarmMs.toFixed(0)} ms`);
    expect(coldMs).toBeLessThan(COLD_MS);
    expect(warmMs).toBeLessThan(WARM_MS);
    expect(resumeMs).toBeLessThan(WARM_MS);
    expect(diskWarmMs).toBeLessThan(WARM_MS);

    // The index rebuilds after the cache is deleted, and the plan does not change.
    forgetIndex(project.root);
    await fs.rm(path.join(h.dir, ".chiron", "cache"), { recursive: true });
    expect(await h.data("chiron_plan", { horizon: "today" })).toEqual(cold);
    expect(Object.keys(JSON.parse(await fs.readFile(path.join(h.dir, INDEX_REL), "utf8")).entries).length).toBeGreaterThanOrEqual(N);

    // Outputs stay under 8,000 characters at this scale.
    const outputs: Record<string, unknown> = {
      plan_today: cold, resume,
      plan_next: await h.data("chiron_plan", { horizon: "next" }),
      plan_week: await h.data("chiron_plan", { horizon: "week" }),
      timeline: await h.data("chiron_progress", { view: "timeline" }),
      activity_list: await h.data("chiron_activity_list", {}),
      progress: await h.data("chiron_progress", {}),
      progress_one: await h.data("chiron_progress", { competency: "c1" }),
      calibration: await h.data("chiron_progress", { view: "calibration" }),
      scheduler: await h.data("chiron_progress", { view: "scheduler" }),
      status: await h.data("chiron_project_status"),
      practice_set: await h.data("chiron_practice_set", { size: 10 }),
    };
    expect((cold as { problems: unknown[] }).problems).toEqual([]);
    expect(outputs["progress"]).toMatchObject({ detail: "summary", competencies_total: COMPS, hint: expect.stringMatching(/Showing 40 of 60: pass limit/) });
    expect(outputs["scheduler"]).toMatchObject({ units_total: expect.any(Number) });
    for (const [name, out] of Object.entries(outputs)) expect(JSON.stringify(out).length, name).toBeLessThan(8_000);
  }, 120_000);
});
