import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { systemClock } from "../src/core/clock.js";
import { invoke } from "../src/tools/registry.js";
import type { Runtime } from "../src/storage/project.js";

let dir: string, rt: Runtime;
const call = (name: string, args: Record<string, unknown> = {}) => invoke(rt, name, { project_root: dir, ...args }, { discover: false });
const data = async (name: string, args: Record<string, unknown> = {}) => {
  const r = await call(name, args);
  if (!r.ok) throw new Error(`${name}: ${r.error.code} ${r.error.message}`);
  return r.data as any;
};
const err = async (name: string, args: Record<string, unknown>) => { const r = await call(name, args); expect(r.ok).toBe(false); return (r as any).error.message as string; };
const dim = (status: string) => ({ status, basis: status === "not_assessed" ? "unknown" : "model_judgment", check_ids: [] });
const body = (over: Record<string, unknown> = {}) => ({
  evaluator: { kind: "model", name: "test" }, readability: "full",
  dimensions: { correctness: dim("meets"), reasoning: dim("meets"), transfer: dim("not_assessed"), independent_verification: dim("not_assessed") },
  checks: [], outcome: "meets", level_demonstrated: "independent_solution", confidence: "medium", interpretation_uncertain: false,
  misconceptions: [], resolved_misconceptions: [], summary: "s", feedback: "f", limitations: [], verified: ["read"], unverified: [], next_steps: [], ...over,
});

let actId: string, attId: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "chiron-int-"));
  rt = { clock: systemClock, env: {}, cwd: os.tmpdir(), configDir: await fs.mkdtemp(path.join(os.tmpdir(), "chiron-cfg-")), platform: "darwin" };
  await data("chiron_project_init", { name: "P", objective: "o" });
  await data("chiron_competency_upsert", { id: "c", name: "C" });
  actId = (await data("chiron_activity_create", { title: "t", kind: "other", goal: "g", success_condition: "s", competencies: ["c"] })).activity.id;
  attId = (await data("chiron_attempt_record", { activity_id: actId, type: "solution", summary: "x", fidelity: "summary", assistance_level: "none", assistance_evidence: "observed" })).attempt.id;
});

describe("record integrity", () => {
  it("allows one revision per assessment, covering the same attempts, with no duplicate ids", async () => {
    const a = (await data("chiron_assessment_record", { activity_id: actId, attempt_ids: [attId], assessment: body() })).assessment;
    await data("chiron_assessment_record", { activity_id: actId, attempt_ids: [attId], supersedes: a.id, assessment: body() });
    expect(await err("chiron_assessment_record", { activity_id: actId, attempt_ids: [attId], supersedes: a.id, assessment: body() })).toMatch(/already revised/);
    expect(await err("chiron_assessment_record", { activity_id: actId, attempt_ids: [attId, attId], assessment: body() })).toMatch(/duplicates/);
    expect((await data("chiron_progress")).competencies[0].evidence_count).toBe(1);
  });
  it("only resolves misconceptions that were recorded", async () => {
    expect(await err("chiron_assessment_record", { activity_id: actId, attempt_ids: [attId], assessment: body({ resolved_misconceptions: ["never-seen"] }) })).toMatch(/never recorded/);
  });
  it("rejects future-dated and unknown-competency reviews, and answers given away", async () => {
    await data("chiron_assessment_record", { activity_id: actId, attempt_ids: [attId], assessment: body() });
    const future = new Date(Date.now() + 3 * 86_400_000).toISOString();
    expect(await err("chiron_review_record", { competency: "c", outcome: "recalled", assistance: "none", performed_at: future })).toMatch(/future/);
    expect(await err("chiron_review_record", { competency: "phantom", outcome: "recalled", assistance: "none" })).toMatch(/unknown competency/);
    expect(await err("chiron_review_record", { competency: "c", outcome: "recalled", assistance: "generated" })).toMatch(/generated/);
    const r = await data("chiron_review_record", { competency: "c", outcome: "recalled", assistance: "none", confidence: "high" });
    expect(r.next_review.review_step).toBe(1);
    expect((await data("chiron_progress")).competencies[0].retention_confirmed).toBe(false); // same day
  });
  it("keeps a prediction or reflection given without a confidence rating", async () => {
    const t = (await data("chiron_attempt_record", { activity_id: actId, type: "solution", summary: "y", fidelity: "summary", assistance_level: "none", assistance_evidence: "observed", reflection: "the base case was hard" })).attempt;
    expect(t.self_assessment).toEqual({ reflection: "the base case was hard" });
  });
  it("rejects prerequisite cycles and impossible dates", async () => {
    await data("chiron_competency_upsert", { id: "b", name: "B", prerequisites: ["c"] });
    expect(await err("chiron_competency_upsert", { id: "c", name: "C", prerequisites: ["b"] })).toMatch(/cycle/);
    expect(await err("chiron_competency_upsert", { id: "c", name: "C", prerequisites: ["c"] })).toMatch(/own prerequisite/);
    expect((await data("chiron_competency_upsert", { id: "d", name: "D", prerequisites: ["later"] })).warnings[0]).toMatch(/not yet defined/);
    expect(await err("chiron_attempt_record", { activity_id: actId, type: "solution", summary: "z", fidelity: "summary", assistance_level: "none", assistance_evidence: "observed", submitted_at: "2026-02-30T10:00:00Z" })).toMatch(/valid date/);
  });
});
