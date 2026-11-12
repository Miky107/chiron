import * as fs from "node:fs/promises";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { doctor } from "../src/doctor.js";
import { forgetIndex, INDEX_REL, indexFor, inspectIndex } from "../src/storage/index-cache.js";
import { loadState } from "../src/storage/load.js";
import { loadProject } from "../src/storage/project.js";
import { listKind, type Ctx } from "../src/storage/records.js";
import { stringifyYaml } from "../src/storage/yaml.js";
import { at, rev } from "./helpers/fixtures.js";
import { harness, type Harness } from "./helpers/harness.js";

// §15.2 and §20.2 "Storage and integrity": the record index is a cache, never a source of truth.

async function setup(n: number): Promise<{ h: Harness; ctx: Ctx; dir: string; ids: string[] }> {
  const h = await harness("2026-04-01T10:00:00.000Z");
  const ctx: Ctx = { rt: h.rt, project: await loadProject(h.dir) };
  const dir = path.join(h.dir, ".chiron", "reviews");
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const r = rev(at(i % 50, i % 60), i % 5 ? "recalled" : "forgot", { competency: `c${i % 7}`, project_id: ctx.project.meta.id });
    await fs.writeFile(path.join(dir, `${r.id}.yaml`), stringifyYaml(r));
    ids.push(r.id);
  }
  return { h, ctx, dir, ids };
}
const indexFile = (h: Harness) => path.join(h.dir, INDEX_REL);
const reviewsOf = async (ctx: Ctx) => (await loadState(ctx, ["review"])).reviews;
/** Same view, read with no index at all (fresh process, cache deleted). */
async function uncached(ctx: Ctx) {
  forgetIndex(ctx.project.root);
  await fs.rm(path.join(ctx.project.root, INDEX_REL), { force: true });
  return reviewsOf(ctx);
}

describe("record index (§15.2)", () => {
  it("writes the index on first read and serves identical records from it, in memory and from disk", async () => {
    const { h, ctx, ids } = await setup(40);
    const first = await reviewsOf(ctx);
    expect(first.map((r) => r.id).sort()).toEqual([...ids].sort());
    const disk = JSON.parse(await fs.readFile(indexFile(h), "utf8"));
    expect(disk.schema).toBe("chiron.index/v1");
    const entry = disk.entries[`.chiron/reviews/${ids[0]}.yaml`];
    expect(entry).toMatchObject({ size: expect.any(Number), mtime_ms: expect.any(Number), sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(await reviewsOf(ctx)).toEqual(first); // in-memory
    forgetIndex(ctx.project.root);
    expect(await reviewsOf(ctx)).toEqual(first); // from the copy on disk
    expect(await uncached(ctx)).toEqual(first);
  });

  it("rebuilds silently after the cache is deleted or corrupted, or was written by another version", async () => {
    const { h, ctx } = await setup(10);
    const want = await reviewsOf(ctx);
    for (const bad of ["", "{not json", JSON.stringify({ schema: "chiron.index/v1", tool_version: "9.9.9", entries: {} }), JSON.stringify({ schema: "other", entries: [] })]) {
      forgetIndex(ctx.project.root);
      await fs.writeFile(indexFile(h), bad);
      const st = await loadState(ctx, ["review"]);
      expect(st.problems).toEqual([]);
      expect(st.reviews).toEqual(want);
      expect((await inspectIndex(h.dir)).valid).toBe(true); // rewritten
      expect((await inspectIndex(h.dir)).entries).toBe(10);
    }
    forgetIndex(ctx.project.root);
    await fs.rm(path.join(h.dir, ".chiron", "cache"), { recursive: true });
    expect(await reviewsOf(ctx)).toEqual(want);
    expect((await inspectIndex(h.dir)).entries).toBe(10);
  });

  it("re-parses a file whose size or mtime changed, and never trusts a planted entry", async () => {
    const { h, ctx, dir, ids } = await setup(3);
    await reviewsOf(ctx);
    const f = path.join(dir, `${ids[0]}.yaml`);
    const text = await fs.readFile(f, "utf8");
    await fs.writeFile(f, text.replace("competency: c0", "competency: c0-edited"));
    expect((await reviewsOf(ctx)).find((r) => r.id === ids[0])!.competency).toBe("c0-edited");

    // An entry claiming different content but a stale mtime is ignored; a matching one still goes through validation.
    forgetIndex(ctx.project.root);
    const disk = JSON.parse(await fs.readFile(indexFile(h), "utf8"));
    disk.entries[`.chiron/reviews/${ids[1]}.yaml`].mtime_ms = 1;
    disk.entries[`.chiron/reviews/${ids[1]}.yaml`].parsed.competency = "planted";
    disk.entries[`.chiron/reviews/${ids[2]}.yaml`].parsed.outcome = "not-an-outcome";
    await fs.writeFile(indexFile(h), JSON.stringify(disk));
    const st = await loadState(ctx, ["review"]);
    expect(st.reviews.find((r) => r.id === ids[1])!.competency).not.toBe("planted");
    expect(st.problems.map((p) => p.code)).toEqual(["CORRUPT_RECORD"]);
  });

  it("reports a corrupt record as a problem every time and keeps the rest; drops deleted files", async () => {
    const { h, ctx, dir, ids } = await setup(5);
    await fs.writeFile(path.join(dir, `${ids[0]}.yaml`), "schema: chiron.review/v2\nid: [unclosed\n");
    for (let k = 0; k < 2; k++) {
      const st = await loadState(ctx, ["review"]);
      expect(st.reviews).toHaveLength(4);
      expect(st.problems).toHaveLength(1);
      expect(st.problems[0]!.file).toBe(`.chiron/reviews/${ids[0]}.yaml`);
    }
    await fs.rm(path.join(dir, `${ids[1]}.yaml`));
    expect(await reviewsOf(ctx)).toHaveLength(3);
    const disk = JSON.parse(await fs.readFile(indexFile(h), "utf8"));
    expect(Object.keys(disk.entries).some((k) => k.includes(ids[1]!))).toBe(false);
    expect(Object.keys(disk.entries).some((k) => k.includes(ids[0]!))).toBe(false); // failures are never cached
  });

  it("keeps kinds that share a folder apart and counts generations", async () => {
    const { h, ctx } = await setup(2);
    const act = await h.data("chiron_activity_create", { title: "t", kind: "other", role: "practice", scaffold: "full_problem", goal: "g", success_condition: "s", competencies: ["c0"] });
    await h.data("chiron_activity_close", { activity_id: act.activity.id, status: "abandoned", reason: "r" });
    const idx = await indexFor(ctx.project.root);
    expect((await listKind(ctx, "activity")).records).toHaveLength(1);
    expect((await listKind(ctx, "activity_close")).records).toHaveLength(1);
    const again = idx.generation;
    await listKind(ctx, "activity");
    expect(idx.generation).toBe(again); // nothing changed, nothing re-parsed
  });

  it("is reported by doctor: absent, healthy, and unreadable", async () => {
    const { h, ctx } = await setup(3);
    const check = async () => (await doctor(h.rt, { pluginRoot: h.dir, project: { project_root: h.dir } })).checks.find((c: { name: string }) => c.name === "index_cache");
    forgetIndex(ctx.project.root);
    await fs.rm(indexFile(h), { force: true });
    expect(await check()).toMatchObject({ status: "pass", detail: expect.stringContaining("no record index yet") });
    await reviewsOf(ctx);
    expect(await check()).toMatchObject({ status: "pass", detail: expect.stringContaining("3 records indexed") });
    await fs.writeFile(indexFile(h), "{");
    expect(await check()).toMatchObject({ status: "warn", hint: expect.stringContaining("rebuilds") });
  });
});

describe("problem lists stay bounded", () => {
  it("lists the first 20 corrupt files and counts the rest", async () => {
    const { h, dir } = await setup(2);
    for (let i = 0; i < 45; i++) await fs.writeFile(path.join(dir, `chrv_bad${String(i).padStart(6, "0")}.yaml`), "schema: nope\n");
    const r = await h.data("chiron_plan", { horizon: "today" });
    expect(r.problems).toHaveLength(20);
    expect(r.problems_total).toBe(45);
    const few = await setup(1);
    await fs.writeFile(path.join(few.dir, "chrv_bad0000001.yaml"), "schema: nope\n");
    const one = await few.h.data("chiron_plan", { horizon: "today" });
    expect(one.problems).toHaveLength(1);
    expect(one).not.toHaveProperty("problems_total");
  });
});
