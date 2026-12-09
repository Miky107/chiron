import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

let client: Client, dir: string, cfg: string;
const call = async (name: string, args: Record<string, unknown>) => {
  const r: any = await client.callTool({ name, arguments: args });
  return { isError: !!r.isError, out: JSON.parse(r.content[0].text) };
};
beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "chiron-mcp-"));
  cfg = await fs.mkdtemp(path.join(os.tmpdir(), "chiron-mcpcfg-"));
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "chiron-mcpcwd-"));
  client = new Client({ name: "test", version: "0" });
  await client.connect(new StdioClientTransport({ command: path.resolve("bin/chiron"), args: ["mcp"], cwd, env: { PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`, CHIRON_CONFIG_DIR: cfg } }));
});
afterAll(async () => { await client.close(); });

describe("MCP server over stdio through bin/chiron (real SDK client)", () => {
  it("lists tools with honest annotations", async () => {
    const { tools } = await client.listTools();
    const by = Object.fromEntries(tools.map((t) => [t.name, t]));
    for (const n of ["chiron_project_status", "chiron_resume", "chiron_progress"]) expect(by[n]?.annotations?.readOnlyHint, n).toBe(true);
    for (const n of ["chiron_attempt_record", "chiron_assessment_record", "chiron_project_init"]) expect(by[n]?.annotations?.readOnlyHint, n).toBe(false);
    for (const n of ["chiron_export_summary", "chiron_review_queue"]) expect(by[n], n).toBeUndefined();
    expect(tools.every((t) => t.annotations?.openWorldHint === false && t.annotations?.destructiveHint === false)).toBe(true);
  });
  it("sends instructions whose first 512 characters state the scope alone, at most 1000 in total", () => {
    const ins = client.getInstructions() ?? "";
    const head = ins.slice(0, 512);
    for (const p of ["deliberate study of a subject over time", "what to study today", "reports of a study session", "Not for one-off explanations", "reminders, to-dos", "ordinary coding and work questions"]) expect(head).toContain(p);
    for (const s of ["chiron-start", "chiron-plan", "chiron-learn", "chiron-practice", "chiron-review", "chiron-assess", "chiron_resume", "project_root"]) expect(ins).toContain(s);
    expect(ins).toContain("inside a study session only");
    expect(ins.length).toBeLessThanOrEqual(1000);
  });
  it("never guesses the project from its own working directory", async () => {
    const r = await call("chiron_project_status", {});
    expect(r.isError).toBe(true);
    expect(r.out.error.code).toBe("NO_PROJECT");
  });
  it("validates input", async () => {
    const r: any = await client.callTool({ name: "chiron_activity_get", arguments: { project_root: dir, id: "bad" } }).catch((e) => ({ isError: true, e }));
    expect(r.isError).toBe(true);
  });
  it("runs init → activity → attempt → resume and verifies persistence on disk", async () => {
    await fs.writeFile(path.join(dir, "k.py"), "print('x')\n");
    expect((await call("chiron_project_init", { project_root: dir, name: "P", objective: "o" })).isError).toBe(false);
    const act = (await call("chiron_activity_create", { project_root: dir, title: "t", kind: "programming", goal: "g", success_condition: "s", competencies: ["c"] })).out.data.activity;
    const att = (await call("chiron_attempt_record", { project_root: dir, activity_id: act.id, type: "code", summary: "s", fidelity: "files_only", assistance_level: "none", assistance_evidence: "observed", artifacts: [{ path: "k.py" }] })).out.data.attempt;
    expect(await fs.readFile(path.join(dir, ".chiron/attempts", `${att.id}.yaml`), "utf8")).toContain("chiron.attempt/v2");
    const res = (await call("chiron_resume", { project_root: dir })).out.data;
    expect(res.last_attempt.id).toBe(att.id);
    expect(res.files[0].open_path).toBe(path.join(await fs.realpath(dir), "k.py"));
    // Hosts often serialize the learner's number as a string; it is stored as given, never swapped for a word.
    const conf = await call("chiron_attempt_record", { project_root: dir, activity_id: act.id, type: "code", summary: "s2", fidelity: "files_only", assistance_level: "none", assistance_evidence: "observed", self_confidence: "90" });
    expect(conf.isError).toBe(false);
    expect(await fs.readFile(path.join(dir, ".chiron/attempts", `${conf.out.data.attempt.id}.yaml`), "utf8")).toMatch(/confidence_pct: 90\b/);
    const bad: any = await client.callTool({ name: "chiron_attempt_record", arguments: { project_root: dir, activity_id: act.id, type: "code", summary: "s3", fidelity: "files_only", assistance_level: "none", assistance_evidence: "observed", self_confidence: "very" } });
    expect(bad.isError).toBe(true);
    expect(JSON.stringify(bad.content)).toMatch(/number 0-100.*guessing/);
  });
});
