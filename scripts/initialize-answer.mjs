// Writes the answers bin/chiron gives while the standalone binary is still downloading on a machine without Node. Both
// are the real server's own answers, taken from the bundle just built:
//   server/initialize.txt  line 1 lists the protocol versions it accepts (newest first), line 2 holds the rest of the
//                          initialize result as JSON members without the surrounding braces;
//   server/tools.json      the tools/list result on one line, as the stdio server (every tool) sends it.
// Usage: node scripts/initialize-answer.mjs [server/main.js]
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { LATEST_PROTOCOL_VERSION, SUPPORTED_PROTOCOL_VERSIONS } from "@modelcontextprotocol/sdk/types.js";

const REQUESTS = [
  { jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "build", version: "0" } } },
  { jsonrpc: "2.0", method: "notifications/initialized" },
  { jsonrpc: "2.0", id: 1, method: "tools/list" },
];

/** The server's answers to REQUESTS, by id, once every request with an id has one. */
function answers(main, timeoutMs) {
  const child = spawn(process.execPath, [resolve(main)], { stdio: ["pipe", "pipe", "inherit"] });
  const want = REQUESTS.filter((r) => "id" in r).length;
  const done = new Promise((ok, no) => {
    const got = new Map();
    let buf = "";
    child.stdout.on("data", (d) => {
      buf += d;
      for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
        const msg = JSON.parse(buf.slice(0, i));
        buf = buf.slice(i + 1);
        if ("id" in msg) got.set(msg.id, msg);
        if (got.size === want) ok(got);
      }
    });
    child.on("exit", (code) => no(new Error(`server exited (${code}) before answering ${want} requests`)));
    setTimeout(() => no(new Error(`no answers within ${timeoutMs} ms`)), timeoutMs).unref();
  });
  child.stdin.write(REQUESTS.map((r) => JSON.stringify(r) + "\n").join(""));
  return done.finally(() => child.kill());
}

/** The two answer files' contents: `initialize` (initialize.txt) and `tools` (tools.json). */
export async function staticAnswers(main = "server/main.js", { timeoutMs = 15000 } = {}) {
  const got = await answers(main, timeoutMs);
  const init = got.get(0)?.result, list = got.get(1)?.result;
  if (!init?.serverInfo) throw new Error("initialize answer has no serverInfo");
  if (!Array.isArray(list?.tools) || !list.tools.length || list.nextCursor !== undefined) throw new Error("tools/list answer is not one full page of tools");
  const { protocolVersion: _, ...rest } = init;
  return { initialize: `${SUPPORTED_PROTOCOL_VERSIONS.join(" ")}\n${JSON.stringify(rest).slice(1, -1)}\n`, tools: `${JSON.stringify(list)}\n` };
}

/** Write both answer files next to `main`. */
export async function writeStaticAnswers(main = "server/main.js") {
  const { initialize, tools } = await staticAnswers(main);
  writeFileSync(join(dirname(main), "initialize.txt"), initialize);
  writeFileSync(join(dirname(main), "tools.json"), tools);
}

if (import.meta.url === `file://${process.argv[1]}`) await writeStaticAnswers(process.argv[2] ?? "server/main.js");
