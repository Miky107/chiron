import * as fs from "node:fs/promises";
import * as path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { harness, type Harness } from "./helpers/harness.js";

let h: Harness;
beforeEach(async () => { h = await harness(); });
const file = () => fs.readFile(path.join(h.dir, ".chiron/competencies.yaml"), "utf8");

describe("competency upsert", () => {
  it("adds a batch with every field, then reports changed and unchanged entries", async () => {
    const r = await h.data("chiron_competency_upsert", { competencies: [
      { id: "loops", name: "Loops", importance: "core", confusable_with: ["recursion"] },
      { id: "recursion", name: "Recursion", prerequisites: ["loops"], external_refs: [{ system: "acm-cs", id: "SDF-2" }] },
    ] });
    expect(r).toMatchObject({ added: ["loops", "recursion"], changed: [], unchanged: [], errors: [] });
    expect(await file()).toContain("importance: core");
    const again = await h.data("chiron_competency_upsert", { competencies: [{ id: "loops", name: "Loops" }, { id: "recursion", name: "Recursion 2" }] });
    expect(again).toMatchObject({ added: [], changed: ["recursion"], unchanged: ["loops"] });
    const text = await file();
    expect(text).toContain("SDF-2"); // omitted fields keep their value
    expect(text).toMatch(/confusable_with:\n\s+- recursion/);
  });

  it("skips entries with unknown prerequisites or cycles and writes the rest", async () => {
    await h.data("chiron_competency_upsert", { id: "a", name: "A" });
    const r = await h.data("chiron_competency_upsert", { competencies: [
      { id: "b", name: "B", prerequisites: ["a"] },
      { id: "a", name: "A", prerequisites: ["b"] },
      { id: "c", name: "C", prerequisites: ["nope"] },
    ] });
    expect(r.added).toEqual(["b"]);
    expect(r.errors.map((e: { id: string; code: string }) => [e.id, e.code])).toEqual([["a", "CYCLE"], ["c", "UNKNOWN_PREREQUISITE"]]);
    expect(await file()).not.toMatch(/^ {2}c:/m);
  });

  it("dry_run writes nothing; preserves comments; rejects mixed forms", async () => {
    await h.data("chiron_competency_upsert", { id: "a", name: "A" });
    const p = path.join(h.dir, ".chiron/competencies.yaml");
    await fs.writeFile(p, (await file()) + "# keep me\n");
    const before = await file();
    const d = await h.data("chiron_competency_upsert", { competencies: [{ id: "z", name: "Z" }], dry_run: true });
    expect(d).toMatchObject({ added: ["z"], dry_run: true });
    expect(await file()).toBe(before);
    await h.data("chiron_competency_upsert", { competencies: [{ id: "z", name: "Z" }] });
    expect(await file()).toContain("# keep me");
    expect((await h.error("chiron_competency_upsert", { id: "q", name: "Q", competencies: [{ id: "z", name: "Z" }] })).code).toBe("INVALID_INPUT");
    expect((await h.error("chiron_competency_upsert", { id: "q" })).code).toBe("INVALID_INPUT");
    expect((await h.error("chiron_competency_upsert", { competencies: [{ id: "z", name: "Z" }, { id: "z", name: "Y" }] })).code).toBe("INVALID_INPUT");
  });
});
