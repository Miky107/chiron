import { execFileSync, spawn } from "node:child_process";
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
  it("answers a command's --help with its input schema", async () => {
    const r = await run(["progress", "--help"]);
    expect(r.code).toBe(0);
    expect(r.json.data).toMatchObject({ command: "progress", input: expect.any(Object) });
    expect((await run(["doctor", "-h"])).out).toMatch(/schema/);
  });
  it("publishes input schemas and points to them on invalid input", async () => {
    const s = await run(["schema", "activity-create"]);
    expect(s.json.data.input.properties.kind.enum).toContain("math");
    expect(s.json.data.input.required).toContain("success_condition");
    const bad = await run(["activity-create", "--json", JSON.stringify({ title: "t", kind: "exercise", goal: "g", success_condition: "s" })]);
    expect(bad.json.error.hint).toBe("chiron schema activity-create");
  });
  it("timeline is a progress shortcut", async () => {
    const r = await run(["timeline"]);
    expect(r.json.data.summary).toMatch(/^Last 7 days:/);
  });
});

describe("doctor and hook", () => {
  it("doctor reports checks as JSON and passes on a healthy project", async () => {
    const r = await run(["doctor"]);
    expect(r.code).toBe(0);
    const names = r.json.data.checks.map((c: { name: string }) => c.name);
    expect(names).toEqual(expect.arrayContaining(["node", "plugin_root", "registry", "project_writable", "gitattributes", "snapshots"]));
    expect(r.json.data.checks.every((c: { status: string }) => c.status !== "fail")).toBe(true);
  });
  it("doctor exits 1 when a check fails", async () => {
    fs.writeFileSync(path.join(cfg, "projects.yaml"), "schema: nope\n");
    try {
      const r = await run(["doctor"]);
      expect(r.code).toBe(1);
      expect(r.json.ok).toBe(false);
      expect(r.json.data.checks.find((c: { name: string }) => c.name === "registry").status).toBe("fail");
    } finally { fs.rmSync(path.join(cfg, "projects.yaml")); }
  });
  it("session-start hook prints facts, writes nothing and exits 0", async () => {
    const before = fs.readdirSync(path.join(dir, ".chiron"), { recursive: true }).length;
    const t = Date.now();
    const r = await run(["hook", "session-start"]);
    expect(Date.now() - t).toBeLessThan(2000);
    expect(r.code).toBe(0);
    const ctx = r.json.hookSpecificOutput.additionalContext as string;
    expect(ctx.split("\n").length).toBeLessThanOrEqual(2);
    expect(ctx).toMatch(/^Study \(P\): /);
    expect(ctx).not.toMatch(/streak|missed|!/i);
    expect(fs.readdirSync(path.join(dir, ".chiron"), { recursive: true }).length).toBe(before);
  });
  it("the hook reports the project of the current folder before the registry default", async () => {
    const other = fs.mkdtempSync(path.join(os.tmpdir(), "chiron-hook-default-"));
    const cfg2 = fs.mkdtempSync(path.join(os.tmpdir(), "chiron-hook-cfg-"));
    const env = { PATH: process.env.PATH, CHIRON_CONFIG_DIR: cfg2 };
    const sh = (args: string[], cwd: string) => new Promise<string>((res) => {
      const p = spawn(process.execPath, [cli, ...args], { cwd, env });
      let o = "";
      p.stdout.on("data", (c) => (o += c));
      p.on("close", () => res(o));
    });
    await sh(["init", ".", "--name", "Default", "--objective", "o"], other);
    await sh(["project-register", "--json", JSON.stringify({ project_root: other, alias: "dflt", default: true })], other);
    expect(JSON.parse(await sh(["hook", "session-start"], dir)).hookSpecificOutput.additionalContext).toMatch(/^Study \(P\): /);
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), "chiron-hook-none-"));
    expect(JSON.parse(await sh(["hook", "session-start"], empty)).hookSpecificOutput.additionalContext).toMatch(/^Study \(Default\): /);
  });
  it("the hook says nothing outside a project and still exits 0", async () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), "chiron-nohook-"));
    const p = spawn(process.execPath, [cli, "hook", "session-start"], { cwd: empty, env: { PATH: process.env.PATH, CHIRON_CONFIG_DIR: cfg } });
    let o = "";
    p.stdout.on("data", (c) => (o += c));
    const code = await new Promise((res) => p.on("close", res));
    expect(code).toBe(0);
    expect(o).toBe("");
  });
  it("the hook shows a failure to the user as a systemMessage and still exits 0", async () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), "chiron-hookerr-"));
    const hookOut = async (env: Record<string, string>) => {
      const p = spawn(process.execPath, [cli, "hook", "session-start"], { cwd: empty, env: { PATH: process.env.PATH, ...env } });
      let o = "";
      p.stdout.on("data", (c) => (o += c));
      const code = await new Promise((res) => p.on("close", res));
      return { code, json: JSON.parse(o) };
    };
    const gone = await hookOut({ CHIRON_CONFIG_DIR: cfg, CHIRON_PROJECT_ROOT: path.join(empty, "missing") });
    expect(gone.code).toBe(0);
    expect(gone.json).toEqual({ systemMessage: expect.stringMatching(/^chiron: the session-start summary failed \(PROJECT_NOT_FOUND: .*missing.*\); run chiron doctor$/) });
    const badCfg = fs.mkdtempSync(path.join(os.tmpdir(), "chiron-hookerr-cfg-"));
    fs.writeFileSync(path.join(badCfg, "projects.yaml"), "schema: nope\n");
    const corrupt = await hookOut({ CHIRON_CONFIG_DIR: badCfg });
    expect(corrupt.code).toBe(0);
    expect(corrupt.json.systemMessage).toMatch(/^chiron: the session-start summary failed \(/);
    expect(corrupt.json.hookSpecificOutput).toBeUndefined();
  });
  it.skipIf(process.platform === "win32")("a read that never answers gives a budget warning and the hook still exits, well before the host's timeout", async () => {
    // A FIFO with no writer blocks the read of project.yaml forever, as a stalled network or cloud-synced folder does.
    const stuck = fs.mkdtempSync(path.join(os.tmpdir(), "chiron-hookstall-"));
    fs.mkdirSync(path.join(stuck, ".chiron"));
    execFileSync("mkfifo", [path.join(stuck, ".chiron", "project.yaml")]);
    const t0 = Date.now();
    const p = spawn(process.execPath, [cli, "hook", "session-start"], { cwd: stuck, env: { PATH: process.env.PATH, CHIRON_CONFIG_DIR: cfg } });
    let o = "";
    p.stdout.on("data", (c) => (o += c));
    const code = await new Promise((res) => p.on("close", res));
    expect(code).toBe(0);
    expect(Date.now() - t0).toBeLessThan(4000); // the plugin's hook timeout is 5 s; past it the host drops the output
    expect(JSON.parse(o)).toEqual({ systemMessage: "chiron: the session-start summary took longer than 1500 ms and was skipped (run chiron doctor)" });
  }, 15000);

  it("setup agents-md adds, checks and removes the managed block in the current directory", async () => {
    const f = path.join(dir, "AGENTS.md");
    const check = await run(["setup", "agents-md", "--check"]);
    expect(check.code).toBe(1);
    expect(check.json).toMatchObject({ ok: false, data: { action: "added", up_to_date: false } });
    expect(fs.existsSync(f)).toBe(false);
    expect((await run(["setup", "agents-md"])).json).toMatchObject({ ok: true, data: { file: path.join(fs.realpathSync(dir), "AGENTS.md"), action: "added" } });
    expect(fs.readFileSync(f, "utf8")).toMatch(/^<!-- chiron:begin -->\n/);
    expect((await run(["setup", "agents-md", "--check"])).code).toBe(0);
    expect((await run(["setup", "agents-md", "--remove"])).json).toMatchObject({ ok: true, data: { action: "removed" } });
    expect(fs.existsSync(f)).toBe(false);
    expect((await run(["setup", "agents-md", "--file", "CLAUDE.md"])).json.data.file).toBe(path.join(fs.realpathSync(dir), "CLAUDE.md"));
    expect((await run(["setup", "claude"])).json.error.code).toBe("INVALID_INPUT");
    expect((await run(["setup", "agents-md", "--bogus"])).json.error.code).toBe("INVALID_INPUT");
    expect((await run(["progress", "--remove"])).json.error.code).toBe("INVALID_INPUT");
  });
  it("chiron mcp serves MCP over stdio", async () => {
    const p = spawn(process.execPath, [cli, "mcp"], { cwd: dir, env: { PATH: process.env.PATH, CHIRON_CONFIG_DIR: cfg }, stdio: ["pipe", "pipe", "pipe"] });
    let o = "";
    const line = new Promise<string>((res, rej) => {
      const t = setTimeout(() => rej(new Error("no answer")), 5000);
      p.stdout.on("data", (c) => { o += c; if (o.includes("\n")) { clearTimeout(t); res(o.split("\n")[0]!); } });
    });
    p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } }) + "\n");
    const msg = JSON.parse(await line);
    p.kill();
    expect(msg).toMatchObject({ id: 1, result: { serverInfo: { name: "chiron" } } });
  });
});
