import { describe, expect, it } from "vitest";
import { trialsOf } from "../src/domain/memory.js";
import { plan } from "../src/domain/planner.js";
import type { Competency } from "../src/domain/schema.js";
import { acquire, at, now, rev, study } from "./helpers/fixtures.js";
import { harness } from "./helpers/harness.js";

const comp = (): Competency => ({ name: "n", prerequisites: [], importance: "core", confusable_with: [], external_refs: [] });
const ids = Array.from({ length: 30 }, (_, i) => `u${String(i).padStart(2, "0")}`);

describe("planned self-explanation (§6)", () => {
  it("flags a deterministic third of due reviews of units that are not durable", () => {
    const d = study({ competencies: Object.fromEntries(ids.map((u) => [u, comp()])), reviews: ids.flatMap((u, i) => acquire(0, u, `s${i}`)) });
    const reviews = (p: ReturnType<typeof plan>) => p.blocks.flatMap((b) => b.entries).filter((e) => e.rule === "due_review");
    const es = reviews(plan(d, { now: now(20), horizon: "today", budget_min: 500 }));
    expect(es.length).toBe(30);
    const flagged = es.filter((e) => e.elaborate);
    expect(flagged.length).toBeGreaterThanOrEqual(5);
    expect(flagged.length).toBeLessThanOrEqual(15);
    expect(flagged[0]!.reason).toMatch(/why does this hold, and when would it fail\?.*key ideas/);
    expect(reviews(plan(d, { now: now(20), horizon: "today", budget_min: 500 })).filter((e) => e.elaborate).map((e) => e.target)).toEqual(flagged.map((e) => e.target));
  });

  it("never flags a durable unit", () => {
    // Recalled on 3 later days with the last gap of a week or more: durable.
    const reviews = [...acquire(0), rev(at(2), "recalled"), rev(at(6), "recalled"), rev(at(16), "recalled")];
    const d = study({ competencies: { c: comp() }, reviews });
    const es = plan(d, { now: now(200), horizon: "today" }).blocks.flatMap((b) => b.entries).filter((e) => e.rule === "due_review");
    expect(es.length).toBe(1);
    expect(es[0]!.elaborate).toBeUndefined();
  });

  it("records the elaboration result on the review and its trial", async () => {
    const h = await harness();
    await h.data("chiron_competency_upsert", { competencies: [{ id: "c", name: "C" }] });
    const r = await h.data("chiron_review_record", { competency: "c", outcome: "recalled", elaboration: "missed" });
    expect(r.review.elaboration).toBe("missed");
    expect(trialsOf(study({ reviews: [rev(at(0), "recalled", { elaboration: "met" })] }))[0]!.elaboration).toBe("met");
  });
});
