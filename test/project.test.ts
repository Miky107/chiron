import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { projectSelector, registerProject, resolveProject } from "../src/storage/project.js";
import { harness } from "./helpers/harness.js";

describe("project selection", () => {
  it("treats separators, dots and tildes as paths", async () => {
    const h = await harness();
    expect(await projectSelector(h.rt, "./x")).toEqual({ project_root: "./x" });
    expect(await projectSelector(h.rt, "a/b")).toEqual({ project_root: "a/b" });
    expect(await projectSelector(h.rt, "..")).toEqual({ project_root: ".." });
    expect("project_root" in (await projectSelector(h.rt, "~/p"))).toBe(true);
    expect(await projectSelector(h.rt, "some-alias")).toEqual({ project: "some-alias" });
  });

  it("treats an existing directory as a path and rejects a name that is both a directory and an alias", async () => {
    const h = await harness();
    const rt = { ...h.rt, cwd: h.dir };
    const name = "course";
    await fs.mkdir(path.join(h.dir, name));
    expect(await projectSelector(rt, name)).toEqual({ project_root: name });
    await registerProject(rt, h.dir, name);
    await expect(projectSelector(rt, name)).rejects.toMatchObject({ code: "AMBIGUOUS_PROJECT" });
  });

  it("resolves the registry default when nothing is selected, and NO_PROJECT otherwise", async () => {
    const h = await harness();
    await expect(resolveProject(h.rt, {}, { discover: false })).rejects.toMatchObject({ code: "NO_PROJECT" });
    await registerProject(h.rt, h.dir, "main", true);
    expect((await resolveProject(h.rt, {}, { discover: false })).root).toBe(await fs.realpath(h.dir).catch(() => h.dir));
  });

  it("init is idempotent and reports differences instead of overwriting", async () => {
    const h = await harness();
    const again = await h.data("chiron_project_init", { name: "P", objective: "other" });
    expect(again.created).toBe(false);
    expect(again.differs).toEqual(["objective"]);
    expect(again).toMatchObject({ timezone: "UTC", note: expect.stringMatching(/pass timezone at init/) });
  });
  it("init stores the learner's timezone and rejects unknown zones", async () => {
    const h = await harness();
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "chiron-tz-"));
    expect((await h.error("chiron_project_init", { project_root: dir, name: "T", objective: "o", timezone: "Mars/Olympus" })).code).toBe("INVALID_INPUT");
    const r = await h.data("chiron_project_init", { project_root: dir, name: "T", objective: "o", timezone: "America/Bogota" });
    expect(r).toMatchObject({ created: true, timezone: "America/Bogota" });
    expect(await fs.readFile(path.join(dir, ".chiron/project.yaml"), "utf8")).toMatch(/timezone: America\/Bogota/);
  });
});
