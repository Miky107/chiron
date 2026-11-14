import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { projectSelector, registerProject, resolveProject } from "../src/storage/project.js";
import { detectTimezone } from "../src/core/timezone.js";
import { invoke } from "../src/tools/registry.js";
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
    expect(again).toMatchObject({ timezone: detectTimezone({}).timezone });
    expect(again.note).toBeUndefined();
  });
  it("init stores the learner's timezone and rejects unknown zones", async () => {
    const h = await harness();
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "chiron-tz-"));
    expect((await h.error("chiron_project_init", { project_root: dir, name: "T", objective: "o", timezone: "Mars/Olympus" })).code).toBe("INVALID_INPUT");
    const r = await h.data("chiron_project_init", { project_root: dir, name: "T", objective: "o", timezone: "America/Bogota" });
    expect(r).toMatchObject({ created: true, timezone: "America/Bogota" });
    expect(await fs.readFile(path.join(dir, ".chiron/project.yaml"), "utf8")).toMatch(/timezone: America\/Bogota/);
  });

  it("init without a zone records the detected one and says so instead of asking", async () => {
    const h = await harness();
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "chiron-tz-"));
    const r = await invoke({ ...h.rt, env: { TZ: ":Asia/Tokyo" } }, "chiron_project_init", { project_root: dir, name: "T", objective: "o" }, { discover: false });
    expect(r).toMatchObject({ ok: true, data: { created: true, timezone: "Asia/Tokyo", timezone_source: "detected", note: expect.stringMatching(/chiron_project_settings/) } });
    expect(await fs.readFile(path.join(dir, ".chiron/project.yaml"), "utf8")).toMatch(/timezone: Asia\/Tokyo/);
  });

  it("detects TZ, then the host zone, then falls back to UTC", () => {
    expect(detectTimezone({ TZ: "Europe/Madrid" }, () => "Asia/Tokyo")).toEqual({ timezone: "Europe/Madrid", source: "detected" });
    expect(detectTimezone({ TZ: "Nowhere/Land" }, () => "Asia/Tokyo")).toEqual({ timezone: "Asia/Tokyo", source: "detected" });
    expect(detectTimezone({}, () => undefined)).toEqual({ timezone: "UTC", source: "default" });
  });

  it("settings change the zone and the day start in place, and reject unknown zones", async () => {
    const h = await harness();
    expect((await h.error("chiron_project_settings", { timezone: "Mars/Olympus" })).code).toBe("INVALID_INPUT");
    const r = await h.data("chiron_project_settings", { timezone: "America/Lima", day_starts_at: "05:30" });
    expect(r).toMatchObject({ changed: ["timezone", "day_starts_at"], settings: { timezone: "America/Lima", day_starts_at: "05:30", stale_activity_days: 14 } });
    expect(await h.data("chiron_project_settings", {})).toMatchObject({ changed: [], settings: { timezone: "America/Lima" } });
    expect(await h.data("chiron_project_status", {})).toBeDefined();
  });
});
