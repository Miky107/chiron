// Smoke test of the standalone binary as the plugin starts it: the assembled plugin's launcher, with CHIRON_RUNTIME=binary
// and no Node on its PATH, downloads this machine's build from build/bin (a file:// release), verifies it and runs it.
// Checks the MCP handshake, the CLI, doctor and the session-start hook (which starts the binary again as a child), and
// prints the cold (download) and warm start times. Needs `pnpm release` and `node scripts/compile.mjs --host` first.
// Usage: node scripts/binary-smoke.mjs [--release-url <url>]   (default file://<repo>/build/bin)
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { stdioCheck } from "./stdio-check.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const plugin = resolve(root, "build/marketplace/plugins/chiron");
const args = process.argv.slice(2);
const url = args.includes("--release-url") ? args[args.indexOf("--release-url") + 1] : `file://${join(root, "build", "bin")}`;
const data = mkdtempSync(join(tmpdir(), "chiron-binsmoke-data-"));
const cwd = mkdtempSync(join(tmpdir(), "chiron-binsmoke-cwd-"));
// /usr/bin and /bin hold curl, sh and the coreutils the launcher uses, and no Node on the machines this runs on.
const env = { PATH: "/usr/bin:/bin", HOME: data, CLAUDE_PLUGIN_DATA: data, CHIRON_RUNTIME: "binary", CHIRON_RELEASE_URL: url, CHIRON_CONFIG_DIR: data };
const die = (m) => { console.error(`binary-smoke FAIL: ${m}`); process.exit(1); };

function run(cliArgs) {
  const t = performance.now();
  const r = spawnSync(join(plugin, "bin", "chiron"), cliArgs, { cwd, env, encoding: "utf8", timeout: 120_000 });
  return { ...r, ms: Math.round(performance.now() - t) };
}

if (spawnSync("/bin/sh", ["-c", "command -v node"], { env }).status === 0) die(`node is on ${env.PATH}; the smoke must run without it`);
const cold = run(["--version"]);
if (cold.status !== 0) die(`cold start: ${cold.stderr.trim()}`);
const version = cold.stdout.trim();
const warm = run(["--version"]);
if (warm.status !== 0 || warm.stdout.trim() !== version) die(`warm start: ${warm.stderr.trim()}`);
const cache = readdirSync(join(data, "bin", version));
if (!cache.includes("chiron") || !cache.includes(".verified")) die(`cache holds ${cache.join(", ")}`);

const doctor = JSON.parse(run(["doctor"]).stdout);
const check = (name) => doctor.data.checks.find((c) => c.name === name);
if (check("runtime")?.status !== "pass") die(`doctor runtime check: ${JSON.stringify(check("runtime"))}`);
if (check("plugin_root")?.status !== "pass") die(`doctor plugin_root check: ${JSON.stringify(check("plugin_root"))}`);

const hook = run(["hook", "session-start"]);
if (hook.status !== 0 || /systemMessage/.test(hook.stdout)) die(`hook: ${hook.stdout.trim()} ${hook.stderr.trim()}`);

const mcp = await stdioCheck(plugin, { env }).catch((e) => die(`stdio: ${e.message}`));
console.log(`binary-smoke ok: v${version}, cold start ${cold.ms} ms (download + verify from ${url.split("://")[0]}), warm start ${warm.ms} ms, ${mcp.tools} MCP tools over ${mcp.protocol}, doctor ${doctor.data.summary}`);
