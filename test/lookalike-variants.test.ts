import { describe, expect, it } from "vitest";
import { partnerGaps } from "../src/domain/interleave.js";
import { plan } from "../src/domain/planner.js";
import type { Competency } from "../src/domain/schema.js";
import { acquire, item, now, study } from "./helpers/fixtures.js";
import { harness } from "./helpers/harness.js";

const comp = (confusable_with: string[] = []): Competency => ({ name: "n", prerequisites: [], importance: "core", confusable_with, external_refs: [] });

describe("variants for look-alikes (§7.5)", () => {
  it("names the look-alikes that have no items to interleave with", () => {
    const comps = { c: comp(["k", "m"]), k: comp(), m: comp() };
    expect(partnerGaps("c", comps, [item({ competency: "m" })])).toEqual(["its look-alike k has no practice items, so it cannot be interleaved with c: write a variant of k with chiron_item_upsert"]);
    expect(partnerGaps("k", comps, [item({ competency: "c" })])).toEqual([]);
    expect(partnerGaps("c", { c: comp() }, [])).toEqual([]);
  });

  it("asks for the variants on a due review of a unit with a look-alike that has none", () => {
    const d = study({ competencies: { c: comp(["k"]), k: comp() }, reviews: acquire(0), items: [item(), item({ competency: "k", kind: "prequestion" })] });
    const e = plan(d, { now: now(20), horizon: "today" }).blocks.flatMap((b) => b.entries).find((x) => x.rule === "due_review" && x.target === "c")!;
    expect(e.reason).toMatch(/look-alike k has no practice items.*chiron_item_upsert/);
  });

  it("lists the gap in practice_set", async () => {
    const h = await harness();
    await h.data("chiron_competency_upsert", { competencies: [{ id: "c", name: "C", confusable_with: ["k"] }, { id: "k", name: "K" }] });
    await h.data("chiron_item_upsert", { item: { competency: "c", kind: "recall", prompt: "2+2?", check: { mode: "exact", answer: "4" }, author: "agent" } });
    const set = await h.data("chiron_practice_set", { competencies: ["c"], size: 4 });
    expect(set.gaps).toContain("c: its look-alike k has no practice items, so it cannot be interleaved with c: write a variant of k with chiron_item_upsert");
  });
});
