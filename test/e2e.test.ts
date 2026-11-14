import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { systemClock } from "../src/core/clock.js";
import { invoke } from "../src/tools/registry.js";
import { ctx } from "../src/tools/common.js";
import { getReviewQueue } from "../src/storage/store.js";
import type { Runtime } from "../src/storage/project.js";

let dir: string, cfg: string, rt: Runtime;
const call = async (name: string, args: Record<string, unknown> = {}, discover = false) => invoke(rt, name, { project_root: dir, ...args }, { discover });
const data = async (name: string, args: Record<string, unknown> = {}) => {
  const r = await call(name, args);
  if (!r.ok) throw new Error(`${name}: ${r.error.code} ${r.error.message}`);
  return r.data as any;
};
const body = (over: Record<string, unknown> = {}) => ({
  evaluator: { kind: "model", name: "test" }, readability: "full",
  dimensions: { correctness: { status: "partial", basis: "model_judgment", check_ids: [] }, reasoning: { status: "partial", basis: "model_judgment", check_ids: [] }, transfer: { status: "not_assessed", basis: "unknown", check_ids: [] }, independent_verification: { status: "not_assessed", basis: "unknown", check_ids: [] } },
  checks: [], outcome: "partially_meets", level_demonstrated: "guided_application", confidence: "medium", interpretation_uncertain: false,
  misconceptions: [{ tag: "off-by-one", description: "bound is off by one" }],
  summary: "Works, edge case missing.", feedback: "Fix the loop bound.", limitations: ["Kernel was not run."], verified: ["Read the source"], unverified: ["Runtime behaviour"], next_steps: [{ type: "practice", description: "Handle the empty list" }], ...over,
});

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "chiron-e2e-"));
  cfg = await fs.mkdtemp(path.join(os.tmpdir(), "chiron-cfg-"));
  rt = { clock: systemClock, env: {}, cwd: os.tmpdir(), configDir: cfg, platform: "darwin" };
});

describe("standalone learning loop in an arbitrary directory", () => {
  it("init → activity → guided attempt → assessment → edit → resume", async () => {
    await fs.writeFile(path.join(dir, "solution.py"), "def add(): pass\n");
    await fs.writeFile(path.join(dir, "notes.pdf"), "%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n");
    expect((await data("chiron_project_init", { name: "Course", objective: "Learn programming" })).created).toBe(true);
    await data("chiron_competency_upsert", { id: "loops-basic", name: "Loop bounds" });
    const act = (await data("chiron_activity_create", { title: "Sum a list", kind: "programming", goal: "Write a sum function", success_condition: "Correct for any n", competencies: ["loops-basic"], challenge_file: "solution.py" })).activity;

    const att = (await data("chiron_attempt_record", { activity_id: act.id, type: "code", summary: "first try", fidelity: "files_only", assistance_level: "hint", assistance_evidence: "user_reported", artifacts: [{ path: "solution.py" }, { path: "notes.pdf" }] })).attempt;
    expect(att.artifacts[0].sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(await fs.readFile(path.join(dir, "solution.py"), "utf8")).toContain("def"); // not moved

    const a1 = (await data("chiron_assessment_record", { activity_id: act.id, attempt_ids: [att.id], assessment: body() })).assessment;
    await fs.writeFile(path.join(dir, "solution.py"), "def add(): return 1\n");

    const view = await data("chiron_activity_get", { id: act.id });
    expect(view.assessments[0].artifacts.find((r: any) => r.path === "solution.py").currency).toBe("changed");
    expect(view.assessments[0].artifacts.find((r: any) => r.path === "solution.py").sha256).toBe(a1.artifacts.find((r: any) => r.path === "solution.py").sha256);

    // fresh "session": only project_root is known
    const r = await data("chiron_resume");
    expect(r.unresolved_misconceptions).toContain("off-by-one");
    expect(r.last_assessment.id).toBe(a1.id);
    expect(r.files.some((f: any) => f.path === "solution.py" && f.currency === "changed")).toBe(true);
    const pr = await data("chiron_progress");
    expect(pr.competencies[0].independence_confirmed).toBe(false);
    // Progress flags edited evidence just as resume does.
    expect(pr.competencies[0].evidence_changed).toEqual({ assessment_id: a1.id, files: [{ path: "solution.py", currency: "changed" }] });
    expect(pr.note).toMatch(/historical/);
  });

  it("refuses overclaiming and never overwrites", async () => {
    await fs.writeFile(path.join(dir, "a.py"), "print(1)\n");
    await data("chiron_project_init", { name: "P", objective: "o" });
    const act = (await data("chiron_activity_create", { title: "t", kind: "programming", goal: "g", success_condition: "s", competencies: ["c"] })).activity;
    const att = (await data("chiron_attempt_record", { activity_id: act.id, type: "code", summary: "s", fidelity: "files_only", assistance_level: "generated", assistance_evidence: "observed", artifacts: [{ path: "a.py" }] })).attempt;
    const bad = await call("chiron_assessment_record", { activity_id: act.id, attempt_ids: [att.id], assessment: body({ level_demonstrated: "independent_solution" }) });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error.code).toBe("RULE_VIOLATION");
    const again = await data("chiron_attempt_record", { activity_id: act.id, type: "code", summary: "s", fidelity: "files_only", assistance_level: "none", assistance_evidence: "observed", client_ref: "x" });
    const dup = await data("chiron_attempt_record", { activity_id: act.id, type: "code", summary: "s", fidelity: "files_only", assistance_level: "none", assistance_evidence: "observed", client_ref: "x" });
    expect(dup.created).toBe(false);
    expect(dup.attempt.id).toBe(again.attempt.id);
    const lie = await call("chiron_attempt_record", { activity_id: act.id, type: "code", summary: "s", fidelity: "files_only", assistance_level: "none", assistance_evidence: "observed", hints: 2 });
    expect(lie.ok === false && lie.error.code).toBe("RULE_VIOLATION");
    const rated = await data("chiron_attempt_record", { activity_id: act.id, type: "code", summary: "s", fidelity: "files_only", assistance_level: "hint", assistance_evidence: "observed", hints: 1, self_confidence: "high", predicted_outcome: "meets" });
    expect(rated.attempt.self_assessment).toEqual({ confidence_pct: 90, predicted_outcome: "meets" });
    const we = (await data("chiron_activity_create", { title: "w", kind: "math", scaffold: "worked_example", goal: "g", success_condition: "s", competencies: ["c"] })).activity;
    const watt = (await data("chiron_attempt_record", { activity_id: we.id, type: "explanation", summary: "s", fidelity: "summary", assistance_level: "none", assistance_evidence: "observed" })).attempt;
    const over = await call("chiron_assessment_record", { activity_id: we.id, attempt_ids: [watt.id], assessment: body() });
    expect(over.ok === false && over.error.message).toMatch(/worked_example/);
  });
});

describe("safety and failure modes", () => {
  it("MCP mode requires an explicit project; CLI mode discovers upward", async () => {
    await data("chiron_project_init", { name: "P", objective: "o" });
    const sub = path.join(dir, "deep"); await fs.mkdir(sub);
    const mcp = await invoke({ ...rt, cwd: dir }, "chiron_project_status", {}, { discover: false });
    expect(mcp.ok === false && mcp.error.code).toBe("NO_PROJECT");
    const cli = await invoke({ ...rt, cwd: sub }, "chiron_project_status", {}, { discover: true });
    expect(cli.ok).toBe(true);
  });
  it("rejects a missing directory, double init, outside paths, secrets and symlinks", async () => {
    const miss = await invoke(rt, "chiron_project_init", { project_root: path.join(dir, "nope"), name: "P", objective: "o" }, { discover: false });
    expect(miss.ok).toBe(false);
    await data("chiron_project_init", { name: "P", objective: "o" });
    const again = await data("chiron_project_init", { name: "P", objective: "other" });
    expect(again).toMatchObject({ created: false, differs: ["objective"] });
    expect(await fs.readFile(path.join(dir, ".chiron/.gitattributes"), "utf8")).toContain("*.jsonl merge=union");
    const act = (await data("chiron_activity_create", { title: "t", kind: "other", goal: "g", success_condition: "s", competencies: ["c"] })).activity;
    const base = { activity_id: act.id, type: "code", summary: "s", fidelity: "files_only", assistance_level: "none", assistance_evidence: "observed" };
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), "chiron-out-"));
    await fs.writeFile(path.join(outside, "x.txt"), "x");
    await fs.writeFile(path.join(dir, ".env"), "KEY=1");
    await fs.symlink(path.join(outside, "x.txt"), path.join(dir, "link.txt"));
    const code = async (p: string, extra = {}) => { const r = await call("chiron_attempt_record", { ...base, artifacts: [{ path: p, ...extra }] }); return r.ok ? "ok" : r.error.code; };
    expect(await code(path.join(outside, "x.txt"))).toBe("EXTERNAL_NOT_ALLOWED");
    expect(await code("../escape.txt")).not.toBe("ok");
    expect(await code(".env")).toBe("UNSAFE_SOURCE");
    expect(await code("link.txt")).toBe("SYMLINK_REFUSED");
    expect(await code(path.join(outside, "x.txt"), { allow_external: true })).toBe("ok");
  });
  it("assesses over a project-files-only server an attempt whose file lives outside, without reading that file", async () => {
    await data("chiron_project_init", { name: "P", objective: "o" });
    const act = (await data("chiron_activity_create", { title: "t", kind: "other", goal: "g", success_condition: "s", competencies: ["c"] })).activity;
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), "chiron-out-"));
    await fs.writeFile(path.join(outside, "x.txt"), "x");
    await fs.writeFile(path.join(dir, "in.txt"), "in");
    const att = (await data("chiron_attempt_record", { activity_id: act.id, type: "code", summary: "s", fidelity: "files_only", assistance_level: "none", assistance_evidence: "observed", artifacts: [{ path: "in.txt" }, { path: path.join(outside, "x.txt"), allow_external: true }] })).attempt;
    const remote = await invoke({ ...rt, projectFilesOnly: true }, "chiron_assessment_record", { project_root: dir, activity_id: act.id, attempt_ids: [att.id], assessment: body() }, { discover: false });
    expect(remote.ok, JSON.stringify(remote)).toBe(true);
    const r = remote.ok ? (remote.data as any) : undefined;
    expect(r.assessment.artifacts.map((a: any) => a.path)).toEqual(["in.txt"]);
    expect(r.warnings.join("\n")).toContain(await fs.realpath(path.join(outside, "x.txt")));
  });
  it("reports corrupt YAML and unsupported schema without crashing", async () => {
    await data("chiron_project_init", { name: "P", objective: "o" });
    const act = (await data("chiron_activity_create", { title: "t", kind: "other", goal: "g", success_condition: "s", competencies: ["c"] })).activity;
    await fs.writeFile(path.join(dir, ".chiron/activities/chact_zzzzzzzz1.yaml"), "a: [unclosed\n");
    await fs.writeFile(path.join(dir, ".chiron/activities/chact_zzzzzzzz2.yaml"), "schema: chiron.activity/v9\n");
    await fs.writeFile(path.join(dir, ".chiron/activities/chact_zzzzzzzz3.yaml"), "schema: chiron.activity/v1\nx: !!js/function 'f'\n");
    const st = await data("chiron_project_status");
    expect(st.counts.activities).toBe(1);
    expect(st.problems.map((p: any) => p.code).sort()).toEqual(["CORRUPT_RECORD", "CORRUPT_RECORD", "UNSUPPORTED_SCHEMA"]);
    expect(act.id).toBeTruthy();
  });
  it("concurrent writers produce distinct, valid records", async () => {
    await data("chiron_project_init", { name: "P", objective: "o" });
    const rs = await Promise.all(Array.from({ length: 8 }, (_, i) => call("chiron_activity_create", { title: `t${i}`, kind: "other", goal: "g", success_condition: "s", competencies: ["c"] })));
    expect(rs.every((r) => r.ok)).toBe(true);
    expect((await data("chiron_project_status")).counts.activities).toBe(8);
  });
  it("registry is explicit and reversible", async () => {
    await data("chiron_project_init", { name: "P", objective: "o" });
    await data("chiron_project_register", { alias: "mine" });
    const viaAlias = await invoke(rt, "chiron_project_status", { project: "mine" }, { discover: false });
    expect(viaAlias.ok).toBe(true);
    await invoke(rt, "chiron_project_unregister", { project: "mine" }, { discover: false });
    expect((await invoke(rt, "chiron_project_status", { project: "mine" }, { discover: false })).ok).toBe(false);
    expect((await data("chiron_project_status")).counts).toBeTruthy(); // data untouched
  });
});

describe("independence and review", () => {
  it("confirms independence only after an unassisted, passing transfer task; review intervals follow recall", async () => {
    await fs.writeFile(path.join(dir, "t.py"), "print(2)\n");
    await data("chiron_project_init", { name: "P", objective: "o" });
    await data("chiron_competency_upsert", { id: "loops", name: "Loops" });
    const base = (await data("chiron_activity_create", { title: "b", kind: "programming", goal: "g", success_condition: "s", competencies: ["loops"] })).activity;
    const tr = (await data("chiron_activity_create", { title: "t", kind: "programming", role: "transfer", transfer_of: base.id, goal: "g", success_condition: "s", competencies: ["loops"] })).activity;
    const att = (await data("chiron_attempt_record", { activity_id: tr.id, type: "code", summary: "s", fidelity: "files_only", assistance_level: "none", assistance_evidence: "observed", artifacts: [{ path: "t.py" }] })).attempt;
    const check = { id: "c1", kind: "test_run", description: "pytest", status: "passed", executed_by: "user", command: "pytest", performed_at: "2026-01-01T00:00:00Z" };
    const dim = (s: string, b: string) => ({ status: s, basis: b, check_ids: b === "test_result" ? ["c1"] : [] });
    await data("chiron_assessment_record", { activity_id: tr.id, attempt_ids: [att.id], assessment: body({
      dimensions: { correctness: dim("meets", "test_result"), reasoning: dim("meets", "model_judgment"), transfer: dim("meets", "model_judgment"), independent_verification: dim("meets", "test_result") },
      checks: [check], outcome: "meets", level_demonstrated: "transfer", confidence: "high", misconceptions: [], verified: ["tests passed"], unverified: [],
    }) });
    const p = (await data("chiron_progress")).competencies.find((c: any) => c.competency === "loops");
    expect(p.independence_confirmed).toBe(true);
    expect(p.level_reached).toBe("transfer");
    const q1 = await getReviewQueue(await ctx(rt, { project_root: dir }, { discover: false }), true);
    expect(q1.due.length).toBe(1);
    expect((await data("chiron_review_record", { competency: "loops", outcome: "forgot", assistance: "none" })).created).toBe(true);
  });
});
