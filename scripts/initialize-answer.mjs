// Writes server/initialize.txt, which bin/chiron sends as the answer to a client's initialize while the standalone
// binary is still downloading on a machine without Node. It is the real server's own answer, taken from the bundle
// just built: line 1 lists the protocol versions it accepts (newest first), line 2 holds the rest of the result as
// JSON members without the surrounding braces. Usage: node scripts/initialize-answer.mjs [server/main.js]
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { LATEST_PROTOCOL_VERSION, SUPPORTED_PROTOCOL_VERSIONS } from "@modelcontextprotocol/sdk/types.js";

export async function initializeAnswer(main = "server/main.js", { timeoutMs = 15000 } = {}) {
  const child = spawn(process.execPath, [resolve(main)], { stdio: ["pipe", "pipe", "inherit"] });
  const first = new Promise((ok, no) => {
    let buf = "";
    child.stdout.on("data", (d) => { buf += d; const i = buf.indexOf("\n"); if (i >= 0) ok(JSON.parse(buf.slice(0, i))); });
    child.on("exit", (code) => no(new Error(`server exited (${code}) before answering initialize`)));
    setTimeout(() => no(new Error(`no initialize answer within ${timeoutMs} ms`)), timeoutMs).unref();
  });
  const params = { protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "build", version: "0" } };
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 0, method: "initialize", params }) + "\n");
  try {
    const { result } = await first;
    if (!result?.serverInfo) throw new Error("initialize answer has no serverInfo");
    const { protocolVersion: _, ...rest } = result;
    return `${SUPPORTED_PROTOCOL_VERSIONS.join(" ")}\n${JSON.stringify(rest).slice(1, -1)}\n`;
  } finally {
    child.kill();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const main = process.argv[2] ?? "server/main.js";
  writeFileSync(join(dirname(main), "initialize.txt"), await initializeAnswer(main));
}
