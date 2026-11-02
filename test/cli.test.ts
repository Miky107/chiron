import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

// The CLI's users are AI agents running commands non-interactively; stdin is often an open pipe.
const cli = path.resolve("cli/chiron.js");
let dir: string, cfg: string;

function run(args: string[], stdin?: string): Promise<{ code: number | null; out: string; json: any }> {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [cli, ...args], { cwd: dir, env: { PATH: process.env.PATH, CHIRON_CONFIG_DIR: cfg }, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    p.stdout.on("data", (c) => (out += c));
    const timer = setTimeout(() => { p.kill(); reject(new Error(`timed out: ${args.join(" ")}`)); }, 5000);
    p.on("close", (code) => { clearTimeout(timer); resolve({ code, out, json: out.startsWith("{") ? JSON.parse(out) : undefined }); });
    if (stdin !== undefined) p.stdin.end(stdin); // otherwise stdin stays open, as under an agent's shell
  });
}

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "chiron-cli-"));
  cfg = fs.mkdtempSync(path.join(os.tmpdir(), "chiron-cli-cfg-"));
  expect((await run(["init", ".", "--name", "P", "--objective", "o"])).json.ok).toBe(true);
});

describe("agent-facing CLI", () => {
  it("never waits on an open stdin and prints one compact JSON line", async () => {
    const r = await run(["progress"]);
    expect(r.code).toBe(0);
    expect(r.json.ok).toBe(true);
    expect(r.out.trim().split("\n")).toHaveLength(1);
  });
  it("reads stdin only with --input -", async () => {
    const r = await run(["competency-upsert", "--input", "-"], JSON.stringify({ id: "k", name: "K" }));
    expect(r.json.ok).toBe(true);
  });
  it("rejects unknown flags and stray arguments as JSON errors", async () => {
    const bad = await run(["progress", "--jsn", "{}"]);
    expect(bad.code).toBe(1);
    expect(bad.json.error.message).toMatch(/unknown flag --jsn/);
    expect((await run(["progress", "extra"])).json.error.message).toMatch(/unexpected argument/);
    expect((await run(["progress", "--json", "[1]"])).json.error.message).toMatch(/JSON object/);
    expect((await run(["progres"])).json.error.hint).toMatch(/did you mean progress\?/);
  });
  it("publishes input schemas and points to them on invalid input", async () => {
    const s = await run(["schema", "activity-create"]);
    expect(s.json.data.input.properties.kind.enum).toContain("math");
    expect(s.json.data.input.required).toContain("success_condition");
    const bad = await run(["activity-create", "--json", JSON.stringify({ title: "t", kind: "exercise", goal: "g", success_condition: "s" })]);
    expect(bad.json.error.hint).toBe("chiron schema activity-create");
  });
});
