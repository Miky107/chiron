import * as fs from "node:fs/promises";
import * as path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { harness, type Harness } from "./helpers/harness.js";

let h: Harness;
beforeEach(async () => {
  h = await harness();
  await h.data("chiron_project_init", { name: "P", objective: "o" });
});

describe("evidence intake (U7)", () => {
  it("returns the existing record when the same bytes are added again, under any name", async () => {
    await fs.writeFile(path.join(h.dir, "notes.md"), "# chapter 1\n");
    await fs.copyFile(path.join(h.dir, "notes.md"), path.join(h.dir, "copy.md"));
    const a = await h.data("chiron_evidence_add", { path: "notes.md" });
    const b = await h.data("chiron_evidence_add", { path: "copy.md" });
    expect(b.evidence_id).toBe(a.evidence_id);
    expect(b.existing).toBe(true);
    expect(b.warnings.join(" ")).toMatch(new RegExp(`already recorded as evidence ${a.evidence_id}`));
    expect(a.existing).toBeUndefined();
    expect(await fs.readdir(path.join(h.dir, ".chiron", "evidence"))).toHaveLength(1);
  });

  it("still records a new transcription or a new link for the same file, and says the file was seen before", async () => {
    await fs.writeFile(path.join(h.dir, "w.md"), "x = 2\n");
    const act = (await h.data("chiron_activity_create", { title: "t", kind: "math", goal: "g", success_condition: "s", uncategorized: true })).activity.id;
    const a = await h.data("chiron_evidence_add", { path: "w.md" });
    const b = await h.data("chiron_evidence_add", { path: "w.md", activity_id: act });
    expect(b.evidence_id).not.toBe(a.evidence_id);
    expect(b.warnings.join(" ")).toMatch(new RegExp(`same file as evidence ${a.evidence_id}`));
    const c = await h.data("chiron_evidence_add", { path: "w.md", activity_id: act, transcription_text: "x = 2", transcription_fidelity: "verbatim" });
    expect(c.evidence_id).not.toBe(b.evidence_id);
    const again = await h.data("chiron_evidence_add", { path: "w.md", activity_id: act, transcription_text: "x = 2", transcription_fidelity: "verbatim" });
    expect(again).toMatchObject({ evidence_id: c.evidence_id, existing: true });
  });

  it("accepts a file over 50 MB only with allow_large", async () => {
    const big = path.join(h.dir, "book.bin");
    await fs.writeFile(big, "");
    await fs.truncate(big, 50 * 1024 * 1024 + 1);
    expect(await h.error("chiron_evidence_add", { path: "book.bin" })).toMatchObject({ code: "FILE_TOO_LARGE" });
    const ok = await h.data("chiron_evidence_add", { path: "book.bin", allow_large: true });
    expect(ok.artifact.bytes).toBe(50 * 1024 * 1024 + 1);
  });
});
