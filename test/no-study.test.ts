import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { registerProject } from "../src/storage/project.js";
import { invoke } from "../src/tools/registry.js";
import { harness } from "./helpers/harness.js";

// "What do I study today?" with no study is answered, not failed: the opening read tools say so and what to offer.
const NO_STUDY = { status: "no_study", next_call: { tool: "chiron_project_init", needs: ["project_root", "name", "objective"] } };

describe("no study set up", () => {
  it("chiron_resume and chiron_plan answer no_study with the offer to create one", async () => {
    const h = await harness();
    for (const [name, args] of [["chiron_resume", {}], ["chiron_plan", { horizon: "today" }]] as const) {
      const r: any = await invoke(h.rt, name, args, { discover: false });
      expect(r.ok, JSON.stringify(r)).toBe(true);
      expect(r.data).toMatchObject(NO_STUDY);
      expect(r.data.offer).toMatch(/offer to create one.*never ask for it/);
      expect(r.data.registered).toBeUndefined();
    }
  });

  it("a folder without .chiron/ is no study either", async () => {
    const h = await harness();
    const empty = await fs.mkdtemp(path.join(os.tmpdir(), "chiron-empty-"));
    const r: any = await invoke(h.rt, "chiron_resume", { project_root: empty }, { discover: false });
    expect(r.data).toMatchObject({ ...NO_STUDY, reason: expect.stringContaining(empty) });
  });

  it("names registered projects so the learner can pick one, unless the server is pinned to its roots", async () => {
    const h = await harness();
    await h.data("chiron_project_init", { name: "P", objective: "o" });
    await registerProject(h.rt, h.dir, "course");
    const missing = path.join(h.dir, "nope");
    const r: any = await invoke(h.rt, "chiron_resume", { project_root: missing }, { discover: false });
    expect(r.data.registered).toEqual([{ alias: "course", root: await fs.realpath(h.dir) }]);
    expect(r.data.offer).toMatch(/registered projects/);
    const pinned: any = await invoke({ ...h.rt, servedRoots: [h.dir] }, "chiron_resume", {}, { discover: false });
    expect(pinned.data).toMatchObject(NO_STUDY);
    expect(pinned.data.registered).toBeUndefined();
  });

  it("other errors still fail", async () => {
    const h = await harness();
    const r: any = await invoke(h.rt, "chiron_project_status", {}, { discover: false });
    expect(r.ok === false && r.error.code).toBe("NO_PROJECT");
  });
});
