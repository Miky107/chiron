// End-to-end smoke of the *built* CLI in a throwaway directory. Exits non-zero on any failure.
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const cli = resolve("build/marketplace/plugins/chiron/cli/chiron.js");
const dir = mkdtempSync(join(tmpdir(), "chiron-smoke-"));
const cfg = mkdtempSync(join(tmpdir(), "chiron-smoke-cfg-"));
const run = (args, input) => JSON.parse(execFileSync(process.execPath, [cli, ...args], { cwd: dir, env: { PATH: process.env.PATH, CHIRON_CONFIG_DIR: cfg }, input: input ?? "" }).toString());
const must = (r, what) => { if (!r.ok) { console.error(`FAIL ${what}`, r.error); process.exit(1); } return r.data; };

writeFileSync(join(dir, "lab.py"), "print('hello')\n");
must(run(["init", ".", "--name", "Smoke", "--objective", "check"]), "init");
const act = must(run(["activity-create", "--json", JSON.stringify({ title: "t", kind: "programming", goal: "g", success_condition: "s", uncategorized: true })]), "activity").activity;
must(run(["attempt-record", "--json", JSON.stringify({ activity_id: act.id, type: "code", summary: "s", fidelity: "files_only", assistance_level: "none", assistance_evidence: "observed", artifacts: [{ path: "lab.py" }] })]), "attempt");
const r = must(run(["resume"]), "resume");
if (r.last_attempt?.activity_id !== act.id) { console.error("FAIL resume did not recover the attempt"); process.exit(1); }
console.log("smoke ok:", dir);

// The assembled plugin must answer initialize and tools/list over stdio, started the way its .mcp.json says.
const { stdioCheck } = await import("./stdio-check.mjs");
const mcp = await stdioCheck("build/marketplace/plugins/chiron", { env: { PATH: process.env.PATH, CHIRON_CONFIG_DIR: cfg, CHIRON_RUNTIME: "node" } }).catch((e) => { console.error("FAIL stdio", e.message); process.exit(1); });
console.log(`stdio ok: ${mcp.tools} tools over ${mcp.protocol}`);
