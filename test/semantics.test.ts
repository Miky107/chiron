import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { systemClock } from "../src/core/clock.js";
import { invoke } from "../src/tools/registry.js";
import { ctx } from "../src/tools/common.js";
import { getReviewQueue } from "../src/storage/store.js";
import type { Runtime } from "../src/storage/project.js";

// Regression tests for evidence semantics: what counts as corroboration, review start and confident error.
let dir: string, rt: Runtime;
const data = async (name: string, args: Record<string, unknown> = {}) => {
  const r = await invoke(rt, name, { project_root: dir, ...args }, { discover: false });
  if (!r.ok) throw new Error(`${name}: ${r.error.code} ${r.error.message}`);
  return r.data as any;
};
const dim = (status: string) => ({ status, basis: status === "not_assessed" ? "unknown" : "model_judgment", check_ids: [] });
const body = (outcome: string, level: string, over: Record<string, unknown> = {}) => ({
  evaluator: { kind: "model", name: "test" }, readability: "full",
  dimensions: { correctness: dim(outcome === "meets" ? "meets" : outcome === "partially_meets" ? "partial" : "not_met"), reasoning: dim("not_assessed"), transfer: dim("not_assessed"), independent_verification: dim("not_assessed") },
  checks: [], outcome, ...(level ? { level_demonstrated: level } : {}), confidence: "medium", interpretation_uncertain: false,
  misconceptions: [], resolved_misconceptions: [], summary: "s", feedback: "f", limitations: [], verified: ["read"], unverified: [],
  next_steps: outcome === "meets" ? [] : [{ type: "practice", description: "retry" }], ...over,
});
async function solve(outcome: string, level: string, assistance = "none", attempt: Record<string, unknown> = {}, over: Record<string, unknown> = {}) {
  const act = (await data("chiron_activity_create", { title: "t", kind: "math", goal: "g", success_condition: "s", competencies: ["c"] })).activity.id;
  const att = (await data("chiron_attempt_record", { activity_id: act, type: "solution", summary: "x", fidelity: "summary", assistance_level: assistance, assistance_evidence: "observed", ...attempt })).attempt.id;
  return data("chiron_assessment_record", { activity_id: act, attempt_ids: [att], assessment: body(outcome, level, over) });
}
const progress = async () => (await data("chiron_progress", { competency: "c" })).competencies[0];
const queue = async () => (await getReviewQueue(await ctx(rt, { project_root: dir }, { discover: false }), true)).due as any[];

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "chiron-sem-"));
  rt = { clock: systemClock, env: {}, cwd: os.tmpdir(), configDir: await fs.mkdtemp(path.join(os.tmpdir(), "chiron-cfg-")), platform: "darwin" };
  await data("chiron_project_init", { name: "P", objective: "o" });
  await data("chiron_competency_upsert", { id: "c", name: "C" });
});

describe("evidence semantics", () => {
  it("does not corroborate or start reviews with partly met work, and asks for a full retry", async () => {
    await solve("partially_meets", "guided_application");
    await solve("partially_meets", "guided_application");
    const p = await progress();
    expect(p.level_status).toBe("provisional");
    expect(p.suggested_next).toMatch(/applying the feedback/);
    expect(await queue()).toEqual([]);
  });
  it("keeps generated work at exposure and out of the review ladder", async () => {
    await solve("meets", "exposure", "generated");
    expect((await progress()).level_reached).toBe("exposure");
    expect(await queue()).toEqual([]);
  });
  it("counts a confident answer with a misconception as a confident error", async () => {
    await solve("partially_meets", "guided_application", "none", { self_confidence: "high" }, { misconceptions: [{ tag: "sign", description: "drops the sign" }] });
    const cal = (await progress()).calibration;
    expect(cal.high_confidence_errors).toBe(1);
    expect(cal.overconfident).toBe(1);
  });
  it("asks for a resubmission, not a worked example, after inconclusive work", async () => {
    const na = dim("not_assessed");
    await solve("inconclusive", "", "none", {}, { readability: "unreadable", dimensions: { correctness: na, reasoning: na, transfer: na, independent_verification: na } });
    expect((await progress()).suggested_next).toMatch(/resubmit/);
  });
  it("accepts high confidence backed by a manual review that ran, timing it when no time is given", async () => {
    const checks = [{ id: "rubric", kind: "manual_review", description: "rubric applied", status: "passed", executed_by: "agent" }];
    const correctness = { status: "meets", basis: "test_result", check_ids: ["rubric"] };
    const r = await solve("meets", "independent_solution", "none", {}, { checks, confidence: "high", dimensions: { correctness, reasoning: dim("meets"), transfer: dim("not_assessed"), independent_verification: dim("not_assessed") } });
    expect(r.assessment.checks[0].performed_at).toBeTruthy();
  });
  it("exports misconceptions, feedback and next steps", async () => {
    await solve("does_not_meet", "", "none", {}, { misconceptions: [{ tag: "sign", description: "drops the sign" }], feedback: "watch the sign" });
    const out = (await data("chiron_export", { format: "markdown" })).content as string;
    expect(out).toMatch(/misconception `sign`: drops the sign/);
    expect(out).toMatch(/feedback: watch the sign/);
    expect(out).toMatch(/next \(practice\): retry/);
    expect(out).toMatch(/suggested next:/);
  });
});
