// Starts an installed or assembled plugin's MCP server exactly as its .mcp.json says, sends initialize and
// tools/list over stdio, and exits non-zero unless both answer. Usage: node scripts/stdio-check.mjs <plugin-root>
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export async function stdioCheck(pluginRoot, { timeoutMs = 15000, env = process.env } = {}) {
  const root = resolve(pluginRoot);
  const cfg = JSON.parse(readFileSync(join(root, ".mcp.json"), "utf8")).mcpServers.chiron;
  // Hosts start plugin servers from the user's folder, never from the plugin: paths must come from the plugin root.
  if (!cfg.command.startsWith("${CLAUDE_PLUGIN_ROOT}/")) throw new Error(`command must start with \${CLAUDE_PLUGIN_ROOT}/: ${cfg.command}`);
  const expand = (s) => s.replaceAll("${CLAUDE_PLUGIN_ROOT}", root);
  const child = spawn(expand(cfg.command), (cfg.args ?? []).map(expand), { cwd: tmpdir(), stdio: ["pipe", "pipe", "pipe"], env });
  let err = "";
  child.stderr.on("data", (d) => (err += d));
  const replies = new Map();
  let buf = "";
  const waiting = new Map();
  child.stdout.on("data", (d) => {
    buf += d;
    for (let i; (i = buf.indexOf("\n")) >= 0; ) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      replies.set(msg.id, msg);
      waiting.get(msg.id)?.(msg);
    }
  });
  const exited = new Promise((r) => child.on("exit", (code) => r(code)));
  const send = (msg) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");
  const request = (id, method, params) => {
    send({ id, method, params });
    return Promise.race([
      replies.has(id) ? Promise.resolve(replies.get(id)) : new Promise((r) => waiting.set(id, r)),
      exited.then((code) => { throw new Error(`server exited (${code}) before answering ${method}: ${err.trim()}`); }),
      new Promise((_, rej) => setTimeout(() => rej(new Error(`no answer to ${method} within ${timeoutMs} ms: ${err.trim()}`)), timeoutMs).unref()),
    ]);
  };
  try {
    const init = await request(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "stdio-check", version: "0" } });
    if (!init.result?.serverInfo) throw new Error(`initialize failed: ${JSON.stringify(init.error ?? init)}`);
    send({ method: "notifications/initialized" });
    const list = await request(2, "tools/list", {});
    const tools = list.result?.tools ?? [];
    if (!tools.length) throw new Error(`tools/list returned no tools: ${JSON.stringify(list.error ?? list.result)}`);
    return { server: init.result.serverInfo, protocol: init.result.protocolVersion, tools: tools.length };
  } finally {
    child.kill();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const r = await stdioCheck(process.argv[2] ?? ".");
    console.log(`stdio ok: ${r.server.name} ${r.server.version}, protocol ${r.protocol}, ${r.tools} tools`);
  } catch (e) {
    console.error(`stdio FAIL: ${e.message}`);
    process.exit(1);
  }
}
