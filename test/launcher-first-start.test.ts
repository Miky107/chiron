import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { SH, TOOLS_LIST, cached, launch, launchEnv, lines, logs, plugin, readLog, release, tmp, type LaunchOptions } from "./helpers/launcher.js";

// `chiron mcp` on a first start, before the binary is downloaded: the client's initialize must never wait for the
// download. The fake release's curl sleeps FAKE_DELAY seconds per file, so a blocked answer would show.

/** A stand-in MCP binary: answers initialize like a server, echoes every other line it gets. */
const MCP_BINARY = `#!/bin/sh
while IFS= read -r l; do
  case $l in *'"initialize"'*) echo '{"result":{"from":"binary"},"jsonrpc":"2.0","id":0}' ;; *) echo "binary got $l" ;; esac
done
`;
const init = (id: string | number, version = "2025-06-18") =>
  JSON.stringify({ method: "initialize", params: { protocolVersion: version, capabilities: {}, clientInfo: { name: "t", version: "0" } }, jsonrpc: "2.0", id });
const LIST = '{"method":"tools/list","jsonrpc":"2.0","id":1}';
const INITIALIZED = '{"method":"notifications/initialized","jsonrpc":"2.0"}';
const CALL = '{"method":"tools/call","params":{"name":"chiron_static","arguments":{"note":"\\"method\\":\\"tools/list\\""}},"jsonrpc":"2.0","id":2}';

/** Starts `chiron mcp <args>`, sends `first`, then `then` once the first stdout line arrives, and closes stdin; `at` holds each line's arrival in ms. */
function session(root: string, first: string, then: string[], o: LaunchOptions, args: string[] = []) {
  const child = spawn(SH, [path.join(root, "bin", "chiron"), "mcp", ...args], { env: launchEnv(o) });
  const started = Date.now();
  let out = "", err = "";
  const at: number[] = [];
  child.stdout.on("data", (d) => {
    out += d;
    while (at.length < lines(out).length && out.endsWith("\n")) at.push(Date.now() - started);
    if (at.length === 1 && !child.stdin.writableEnded) child.stdin.end(then.map((l) => l + "\n").join(""));
  });
  child.stderr.on("data", (d) => (err += d));
  child.stdin.write(first + "\n");
  return new Promise<{ status: number | null; out: string[]; err: string; firstLineMs: number; at: number[] }>((resolve) =>
    child.on("close", (status) => resolve({ status, out: lines(out), err, firstLineMs: at[0] ?? -1, at })));
}

describe("bin/chiron mcp first start", () => {
  it("with Node, serves at once and leaves the binary downloading for the next start", async () => {
    const root = plugin(), data = tmp("data"), rel = release();
    // Each release file takes 2 s: Node's session is over before the binary could be in place.
    const r = launch(root, ["mcp"], { data, rel, node: true, env: { FAKE_DELAY: "2" } });
    expect(r.stdout.trim()).toBe("node-server");
    expect(fs.existsSync(path.join(cached(data), ".verified"))).toBe(false);
    const settled = () => fs.existsSync(path.join(cached(data), ".verified")) && !fs.readdirSync(cached(data)).some((f) => f.startsWith(".download."));
    for (let i = 0; i < 200 && !settled(); i++) await new Promise((w) => setTimeout(w, 50));
    expect(fs.readdirSync(cached(data)).sort()).toEqual([".verified", "SHA256SUMS", "chiron"]);
    expect(readLog(logs(data).curl)).toHaveLength(2);
  });

  it("without Node, answers initialize and tools/list from the build's files, then hands the stream to the binary", async () => {
    const root = plugin(), data = tmp("data"), rel = release(MCP_BINARY);
    const ping = '{"method":"ping","jsonrpc":"2.0","id":"p"}';
    const r = await session(root, init(0), [INITIALIZED, LIST, ping, CALL], { data, rel, env: { FAKE_DELAY: "2" } });
    expect(r.status, r.err).toBe(0);
    expect(r.at[2]).toBeLessThan(2000); // tools/list and ping answered before the first release file arrived
    expect(JSON.parse(r.out[0]!)).toEqual({
      result: { protocolVersion: "2025-06-18", capabilities: { tools: { listChanged: true } }, serverInfo: { name: "chiron", version: "9.8.7" } },
      jsonrpc: "2.0", id: 0,
    });
    expect(JSON.parse(r.out[1]!)).toEqual({ result: JSON.parse(TOOLS_LIST), jsonrpc: "2.0", id: 1 });
    expect(JSON.parse(r.out[2]!)).toEqual({ result: {}, jsonrpc: "2.0", id: "p" });
    // The binary gets initialize (its answer dropped), the notification and the first request the files cannot answer.
    expect(r.out.slice(3)).toEqual([`binary got ${INITIALIZED}`, `binary got ${CALL}`]);
    expect(fs.existsSync(path.join(cached(data), "chiron"))).toBe(true);
  });

  it("a session that ends after tools/list still leaves the binary downloaded for the next start", async () => {
    const data = tmp("data");
    const r = await session(plugin(), init(0), [INITIALIZED, LIST], { data, rel: release(MCP_BINARY) });
    expect(r.status, r.err).toBe(0);
    expect(r.out).toHaveLength(2);
    expect(fs.readdirSync(cached(data)).sort()).toEqual([".verified", "SHA256SUMS", "chiron"]);
  });

  it("other tool profiles and plugins without tools.json let the binary answer tools/list", async () => {
    for (const [root, args] of [[plugin(), ["--tools", "review"]], [plugin({ tools: false }), []]] as const) {
      const r = await session(root, init(0), [INITIALIZED, LIST], { data: tmp("data"), rel: release(MCP_BINARY) }, [...args]);
      expect(r.out.slice(1)).toEqual([`binary got ${INITIALIZED}`, `binary got ${LIST}`]);
    }
  });

  it("offers its newest protocol version to a client asking for an unknown one, and keeps a string id", async () => {
    const r = await session(plugin(), init("a-1", "1999-01-01"), [], { data: tmp("data"), rel: release(MCP_BINARY) });
    expect(JSON.parse(r.out[0]!)).toMatchObject({ id: "a-1", result: { protocolVersion: "2025-11-25" } });
  });

  it("an older plugin without the answer file waits for the download and lets the binary answer", async () => {
    const r = await session(plugin({ initialize: false }), init(0), [LIST], { data: tmp("data"), rel: release(MCP_BINARY) });
    expect(r.out).toEqual(['{"result":{"from":"binary"},"jsonrpc":"2.0","id":0}', `binary got ${LIST}`]);
  });

  it("a failed download after the answers ends the session at the first other request with one stderr line", async () => {
    const r = await session(plugin(), init(0), [LIST, CALL], { data: tmp("data"), offline: true });
    expect(r.status).toBe(1);
    expect(r.out).toHaveLength(2); // initialize and tools/list, served offline
    expect(lines(r.err)).toEqual([expect.stringMatching(/^chiron: cannot download \S+: offline/)]);
  });
});
