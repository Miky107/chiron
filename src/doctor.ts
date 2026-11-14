import * as fsp from "node:fs/promises";
import * as path from "node:path";
import { ChironError } from "./core/errors.js";
import { CHIRON_DIR, VERSION } from "./core/version.js";
import { INDEX_REL, inspectIndex } from "./storage/index-cache.js";
import { configDirOf, readRegistry, resolveProject, type Project, type Runtime } from "./storage/project.js";
import { LISTENER_FILE, tokenPath, type Listener } from "./mcp-http.js";
import { logPath } from "./server-log.js";
import { TOOLS } from "./tools/registry.js";

// `chiron doctor` (design §15.4): in-process checks only. It reads files and stats paths; it never starts a
// process, so the stdio handshake itself is left to the release smoke test and reported as such.

export type Status = "pass" | "warn" | "fail";
export interface Check { name: string; status: Status; detail: string; hint?: string }

const MIN_NODE = 22;
const exists = (p: string) => fsp.stat(p).then(() => true, () => false);

async function dirBytes(dir: string): Promise<number> {
  let total = 0;
  let entries: import("node:fs").Dirent[] = [];
  try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return 0; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) total += await dirBytes(p);
    else if (e.isFile()) total += (await fsp.stat(p).catch(() => ({ size: 0 }))).size;
  }
  return total;
}

function nodeCheck(version: string): Check {
  const major = Number(version.split(".")[0]);
  return major >= MIN_NODE
    ? { name: "node", status: "pass", detail: `Node ${version}` }
    : { name: "node", status: "fail", detail: `Node ${version} is older than ${MIN_NODE}`, hint: `install Node.js ${MIN_NODE} or newer (nodejs.org); the MCP server exits at start on older versions` };
}

/** A standalone binary carries its own runtime: Node is not needed. */
const standaloneCheck = (): Check => ({ name: "runtime", status: "pass", detail: `standalone binary (Bun ${process.versions["bun"] ?? "unknown"}); Node.js is not needed` });

/** What each runtime needs on disk next to the launcher. */
const RUNTIME_FILES = { node: path.join("server", "main.js"), standalone: path.join("bin", "chiron") } as const;

async function pluginCheck(root: string | undefined, standalone: boolean): Promise<Check[]> {
  const handshake: Check = {
    name: "server_handshake",
    status: TOOLS.length > 0 ? "pass" : "fail",
    detail: `${TOOLS.length} tools registered in this build; the stdio handshake is exercised by the release smoke test (doctor starts no processes)`,
  };
  if (!root) return [{ name: "plugin_root", status: "warn", detail: "standalone binary started outside the plugin launcher; no plugin folder to check" }, handshake];
  const rel = RUNTIME_FILES[standalone ? "standalone" : "node"];
  const found = await exists(path.join(root, rel));
  const out: Check[] = [found
    ? { name: "plugin_root", status: "pass", detail: `${root} (${rel} present)` }
    : { name: "plugin_root", status: "fail", detail: `no ${rel} under ${root}`, hint: "reinstall the plugin, or run pnpm build in a source checkout" }];
  if (!(await exists(path.join(root, "plugin.json")))) out.push({ name: "manifest", status: "warn", detail: "plugin.json not found next to the bundle (fine for a CLI-only install)" });
  out.push(found ? handshake : { ...handshake, status: "fail" });
  return out;
}

/** The MCP server logs why it could not start instead of dying silently; surface the last such line. */
async function serverLogCheck(rt: Runtime): Promise<Check> {
  const file = logPath(rt);
  const last = (await fsp.readFile(file, "utf8").catch(() => "")).trim().split("\n").at(-1);
  return last
    ? { name: "server_log", status: "warn", detail: `last MCP start-up problem: ${last.slice(0, 500)}`, hint: `fix the cause, then delete ${file}` }
    : { name: "server_log", status: "pass", detail: `no MCP start-up problems logged (${file})` };
}

/** The HTTP transport, if used: the token file must be private, and a listener file must belong to a live process. */
async function httpChecks(rt: Runtime): Promise<Check[]> {
  const file = tokenPath(rt);
  const st = await fsp.stat(file).catch(() => undefined);
  const mode = st ? (st.mode & 0o777).toString(8).padStart(3, "0") : "";
  const token: Check = !st
    ? { name: "http_token", status: "pass", detail: `no HTTP token file (HTTP not set up; chiron mcp token creates ${file})` }
    : st.mode & 0o077
      ? { name: "http_token", status: "fail", detail: `${file} has mode ${mode}: group or others can read the token`, hint: `chmod 600 ${file}, then chiron mcp token --rotate, since it may have been read` }
      : { name: "http_token", status: "pass", detail: `${file} has mode ${mode}` };
  return [token, await listenerCheck(configDirOf(rt))];
}

/** Every listener record (one per port): live ones are listed, stale or unreadable ones are a warning naming the file. */
async function listenerCheck(dir: string): Promise<Check> {
  const names = (await fsp.readdir(dir).catch(() => [] as string[])).filter((n) => LISTENER_FILE.test(n)).sort();
  const live: string[] = [];
  const stale: { file: string; why: string }[] = [];
  for (const name of names) {
    const file = path.join(dir, name);
    const text = await fsp.readFile(file, "utf8").catch(() => undefined);
    if (text === undefined) continue; // removed by its listener while we looked
    let l: Listener;
    try { l = JSON.parse(text) as Listener; } catch { stale.push({ file, why: `${file} is unreadable` }); continue; }
    let alive = false;
    try { process.kill(l.pid, 0); alive = true; } catch (e) { alive = (e as NodeJS.ErrnoException).code === "EPERM"; }
    if (alive) live.push(`${l.url} (pid ${l.pid}, ${l.tools} tools${l.public ? ", public" : ", loopback only"}, since ${l.started_at})`);
    else stale.push({ file, why: `${file} names pid ${l.pid}, which is not running` });
  }
  const running = live.length ? `${live.join("; ")}; clients reach ${live.length > 1 ? "them" : "it"} only while this machine is awake` : "no HTTP listener running (chiron mcp --http starts one)";
  return stale.length
    ? { name: "http_listener", status: "warn", detail: `${running}; ${stale.map((x) => x.why).join("; ")}`, hint: `delete ${stale.map((x) => x.file).join(", ")}, or restart chiron mcp --http` }
    : { name: "http_listener", status: "pass", detail: running };
}

async function registryCheck(rt: Runtime): Promise<Check> {
  const cfg = configDirOf(rt);
  try {
    const reg = await readRegistry(rt);
    const envRoot = rt.env["CHIRON_PROJECT_ROOT"];
    const def = reg.default ? reg.projects.find((p) => p.alias === reg.default) : undefined;
    if (reg.default && !def) return { name: "registry", status: "warn", detail: `default '${reg.default}' is not a registered project`, hint: "chiron project-register with default: true" };
    if (def && !(await exists(path.join(def.root, CHIRON_DIR, "project.yaml")))) return { name: "registry", status: "warn", detail: `default project folder is gone: ${def.root}`, hint: "chiron project-unregister, then register the new location" };
    const which = envRoot ? `CHIRON_PROJECT_ROOT=${envRoot}` : def ? `default ${def.alias}` : "no default (projects resolve from --project or the current folder)";
    return { name: "registry", status: "pass", detail: `${reg.projects.length} registered in ${cfg}; ${which}` };
  } catch (e) {
    return { name: "registry", status: "fail", detail: `${cfg}/projects.yaml: ${(e as Error).message}`, hint: "fix or remove the registry file" };
  }
}

async function projectChecks(p: Project): Promise<Check[]> {
  const dir = path.join(p.root, CHIRON_DIR);
  const out: Check[] = [];
  try {
    await fsp.access(dir, fsp.constants.W_OK);
    out.push({ name: "project_writable", status: "pass", detail: `${p.meta.name} at ${p.root}` });
  } catch {
    out.push({ name: "project_writable", status: "fail", detail: `${dir} is not writable`, hint: "check the folder's permissions; Chiron writes only inside .chiron/" });
  }
  const attrs = await fsp.readFile(path.join(dir, ".gitattributes"), "utf8").catch(() => "");
  out.push(/^\*\.jsonl\s+merge=union\s*$/m.test(attrs)
    ? { name: "gitattributes", status: "pass", detail: "*.jsonl merge=union" }
    : { name: "gitattributes", status: "warn", detail: ".chiron/.gitattributes lacks '*.jsonl merge=union'", hint: "add that line so append-only logs merge cleanly when the project syncs through git" });
  out.push(await mergeMarkerCheck(dir));
  out.push(await indexCheck(p.root));
  const max = p.meta.settings?.snapshot_max_total_mb ?? 200;
  const mb = (await dirBytes(path.join(dir, "snapshots"))) / 1_048_576;
  out.push(mb > max
    ? { name: "snapshots", status: "warn", detail: `snapshots use ${mb.toFixed(1)} MB, over the ${max} MB cap`, hint: "new snapshots return SNAPSHOT_LIMIT; raise snapshot_max_total_mb or archive old snapshots" }
    : { name: "snapshots", status: "pass", detail: `${mb.toFixed(1)} MB of ${max} MB` });
  return out;
}

/** Records and logs live in plain files that sync through git; a merge that stopped half-way leaves its markers in them. */
const MARKER = /^(<{7}|={7}|>{7})/m;
const NOT_RECORDS = new Set(["snapshots", "cache"]); // copies of learner files and rebuildable state
async function mergeMarkerCheck(dir: string): Promise<Check> {
  const hits: string[] = [];
  const walk = async (rel: string): Promise<void> => {
    const entries = await fsp.readdir(path.join(dir, rel), { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory() && !(rel === "" && NOT_RECORDS.has(e.name))) await walk(r);
      else if (e.isFile() && /\.(ya?ml|jsonl)$/.test(e.name) && MARKER.test(await fsp.readFile(path.join(dir, r), "utf8").catch(() => ""))) hits.push(r);
    }
  };
  await walk("");
  return hits.length
    ? { name: "merge_markers", status: "fail", detail: `merge conflict markers in ${CHIRON_DIR}/: ${hits.sort().join(", ")}`, hint: "resolve each file by hand (keep every record; for an audit log keep both sides' lines), then commit the result" }
    : { name: "merge_markers", status: "pass", detail: "no merge conflict markers in records or logs" };
}

async function indexCheck(root: string): Promise<Check> {
  const ix = await inspectIndex(root);
  const kb = Math.round(ix.bytes / 1024);
  if (!ix.present) return { name: "index_cache", status: "pass", detail: "no record index yet; the next read builds it" };
  if (!ix.valid) return { name: "index_cache", status: "warn", detail: `${INDEX_REL} is unreadable (${kb} KB)`, hint: "harmless: the next read rebuilds it from the YAML records; deleting it is also safe" };
  if (ix.stale_version) return { name: "index_cache", status: "pass", detail: `index written by Chiron ${ix.stale_version}; the next read rebuilds it for ${VERSION}` };
  return { name: "index_cache", status: "pass", detail: `${ix.entries} records indexed (${kb} KB, rebuildable)` };
}

/** Run every check. `pluginRoot` is the folder holding bin/, server/ and cli/; `standalone` means a compiled binary. */
export async function doctor(rt: Runtime, opts: { pluginRoot: string | undefined; standalone?: boolean; nodeVersion?: string; project?: { project_root?: string } | { project?: string } }) {
  const standalone = opts.standalone ?? false;
  const runtime = standalone ? standaloneCheck() : nodeCheck(opts.nodeVersion ?? process.versions.node);
  const checks: Check[] = [runtime, ...(await pluginCheck(opts.pluginRoot, standalone)), await serverLogCheck(rt), ...(await httpChecks(rt)), await registryCheck(rt)];
  try {
    const p = await resolveProject(rt, opts.project ?? {}, { discover: true });
    checks.push(...(await projectChecks(p)));
  } catch (e) {
    const known = e instanceof ChironError && (e.code === "NO_PROJECT" || e.code === "PROJECT_NOT_FOUND");
    checks.push({ name: "project", status: known ? "warn" : "fail", detail: (e as Error).message, ...(e instanceof ChironError && e.hint ? { hint: e.hint } : {}) });
  }
  if (rt.clock.simulated) checks.push({ name: "clock", status: "warn", detail: `CHIRON_NOW moved the clock to ${rt.clock.simulated}: every record written now carries simulated time`, hint: "unset CHIRON_NOW outside throwaway test projects" });
  const count = (s: Status) => checks.filter((c) => c.status === s).length;
  return { version: VERSION, ok: count("fail") === 0, summary: `${count("pass")} pass, ${count("warn")} warn, ${count("fail")} fail`, checks };
}
