import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { startHttp } from "../src/mcp-http.js";
import { invoke } from "../src/tools/registry.js";
import { harness } from "./helpers/harness.js";

const TOKEN = "s".repeat(43);
const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));

/** Run bin/chiron with its own config dir; resolves on exit with the one JSON line it printed. */
function chiron(args: string[], cfg: string): Promise<{ code: number | null; json: any }> {
  return new Promise((resolve, reject) => {
    const p = spawn(path.resolve("bin/chiron"), args, { env: { PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`, CHIRON_CONFIG_DIR: cfg }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    p.stdout.on("data", (c) => (out += c));
    const timer = setTimeout(() => { p.kill(); reject(new Error(`timed out: ${args.join(" ")}`)); }, 10000);
    p.on("close", (code) => { clearTimeout(timer); resolve({ code, json: JSON.parse(out.split("\n")[0]!) }); });
  });
}

describe("the projects a remote transport serves", () => {
  it("serves a registered project and a --project one, and refuses project init and any other root", async () => {
    const h = await harness();
    await h.data("chiron_project_init", { name: "P", objective: "o" });
    const given = await harness();
    await given.data("chiron_project_init", { name: "Q", objective: "o" });
    const other = await harness();
    await other.data("chiron_project_init", { name: "R", objective: "o" });
    await h.data("chiron_project_register", { alias: "p" });
    const rt = { ...h.rt, servedRoots: [given.dir] };
    const call = (args: Record<string, unknown>, name = "chiron_progress") => invoke(rt, name, args, { discover: false }) as Promise<any>;

    expect((await call({ project_root: h.dir })).ok).toBe(true);
    expect((await call({ project_root: given.dir })).ok).toBe(true);
    const init = await call({ project_root: tmp("chiron-new-"), name: "N", objective: "o" }, "chiron_project_init");
    expect(init.error.code).toBe("NOT_SERVED");

    // An existing project, an existing plain directory and a missing path get one answer: nothing tells them apart.
    const answers = await Promise.all([other.dir, tmp("chiron-plain-"), path.join(os.tmpdir(), "chiron-missing-x9")].map((p) => call({ project_root: p })));
    for (const a of answers) expect(a).toEqual(answers[0]);
    expect(answers[0].error.code).toBe("NOT_SERVED");
    // Registering is no way around it: the root to register must already be served.
    expect((await call({ project_root: other.dir }, "chiron_project_register")).error.code).toBe("NOT_SERVED");
    // The same root with a trailing separator is still served.
    expect((await call({ project_root: `${given.dir}${path.sep}` })).ok).toBe(true);
  });

  it("answers the same over HTTP, and the local tool surface is unchanged", async () => {
    const mine = await harness();
    await mine.data("chiron_project_init", { name: "P", objective: "o" });
    const other = await harness();
    await other.data("chiron_project_init", { name: "R", objective: "o" });
    const s = await startHttp({ host: "127.0.0.1", port: 0, token: TOKEN, allowOrigins: [], tools: "all", projects: [mine.dir], log: () => undefined });
    const c = new Client({ name: "test", version: "0" });
    await c.connect(new StreamableHTTPClientTransport(new URL(s.url), { requestInit: { headers: { authorization: `Bearer ${TOKEN}` } } }));
    const text = async (name: string, args: Record<string, unknown>) => ((await c.callTool({ name, arguments: args })) as any).content[0].text as string;
    expect(JSON.parse(await text("chiron_progress", { project_root: mine.dir })).ok).toBe(true);
    const outside = await text("chiron_progress", { project_root: other.dir });
    expect(await text("chiron_progress", { project_root: path.join(os.tmpdir(), "chiron-missing-y7") })).toBe(outside);
    expect(JSON.parse(outside).error.code).toBe("NOT_SERVED");
    // Not listed, so the client is told the tool does not exist.
    expect(((await c.callTool({ name: "chiron_project_init", arguments: { project_root: tmp("chiron-new-"), name: "N", objective: "o" } })) as any).isError).toBe(true);
    await c.close();
    await new Promise<void>((res) => s.server.close(() => res()));
    // Locally (no servedRoots) every root is still reachable.
    expect((await invoke(other.rt, "chiron_progress", { project_root: other.dir }, { discover: false }) as any).ok).toBe(true);
  });

  it("takes --project only with --http, and only for a directory that is already a project", async () => {
    const cfg = tmp("chiron-httpcfg-");
    const noHttp = await chiron(["mcp", "--project", os.tmpdir()], cfg);
    expect(noHttp.code).not.toBe(0);
    expect(noHttp.json.error.message).toContain("--project");
    const notProject = await chiron(["mcp", "--http", "--port", "0", "--project", tmp("chiron-plain-")], cfg);
    expect(notProject.code).not.toBe(0);
    expect(notProject.json.ok).toBe(false);
  });
});
