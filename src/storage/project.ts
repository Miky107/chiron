import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { Clock } from "../core/clock.js";
import { iso } from "../core/clock.js";
import { ChironError } from "../core/errors.js";
import { detectTimezone, isZone, type ZoneSource } from "../core/timezone.js";
import { CHIRON_DIR, SCHEMAS } from "../core/version.js";
import { projectSchema, registrySchema, type ProjectMeta, type Registry } from "../domain/schema.js";
import { atomicWriteText, createTextExclusive, ensureDir, withLock } from "./fsafe.js";
import { newId, PREFIX } from "./ids.js";
import { readYamlFile, stringifyYaml, validateRecord } from "./yaml.js";

export interface Runtime {
  clock: Clock;
  env: NodeJS.ProcessEnv;
  cwd: string;
  configDir?: string;
  host?: string;
  platform?: string;
  /** Set for a remote transport: artifacts must live inside the project, whatever a caller passes. */
  projectFilesOnly?: boolean;
  /** Set for a remote transport: the project roots it serves besides registered ones (see assertServed). */
  servedRoots?: readonly string[];
}
export interface Project { root: string; meta: ProjectMeta }

export const SUBDIRS = [
  "activities", "attempts", "assessments", "reviews", "rediscoveries", "goals", "sessions", "items", "hints", "evidence", "labs", "audit", "exports", "snapshots", "cache",
];
/** Append-only logs merge cleanly when two machines sync the same project through git. */
const GITATTRIBUTES = "*.jsonl merge=union\n";

export function configDirOf(rt: Pick<Runtime, "env" | "configDir">): string {
  if (rt.configDir) return rt.configDir;
  const e = rt.env;
  if (e["CHIRON_CONFIG_DIR"]) return e["CHIRON_CONFIG_DIR"];
  if (e["XDG_CONFIG_HOME"]) return path.join(e["XDG_CONFIG_HOME"], "chiron");
  return path.join(os.homedir(), ".config", "chiron");
}
const registryPath = (rt: Runtime) => path.join(configDirOf(rt), "projects.yaml");

async function isDir(p: string): Promise<boolean> {
  try { return (await fsp.stat(p)).isDirectory(); } catch { return false; }
}

export async function loadProject(root: string): Promise<Project> {
  let real: string;
  try { real = await fsp.realpath(root); } catch { throw new ChironError("PROJECT_NOT_FOUND", `directory does not exist: ${root}`); }
  const marker = path.join(real, CHIRON_DIR, "project.yaml");
  let raw: unknown;
  try { raw = await readYamlFile(marker, marker); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") throw new ChironError("PROJECT_NOT_FOUND", `not a Chiron project (no ${CHIRON_DIR}/project.yaml): ${real}`, "Ask the learner which existing folder should hold the project (never default to the current directory), then initialize it with chiron_project_init (CLI: chiron init <dir>).");
    throw e;
  }
  return { root: real, meta: validateRecord(projectSchema, raw, marker, SCHEMAS.project) };
}

/** Nearest ancestor (including `start`) holding a valid project marker. */
export async function findProjectUp(start: string): Promise<Project | undefined> {
  let cur = path.resolve(start);
  for (;;) {
    try {
      await fsp.stat(path.join(cur, CHIRON_DIR, "project.yaml"));
      return await loadProject(cur);
    } catch (e) {
      if (e instanceof ChironError && e.code !== "PROJECT_NOT_FOUND") throw e;
    }
    const up = path.dirname(cur);
    if (up === cur) return undefined;
    cur = up;
  }
}

export async function readRegistry(rt: Runtime): Promise<Registry> {
  const p = registryPath(rt);
  let raw: unknown;
  try { raw = await readYamlFile(p, p); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { schema: SCHEMAS.registry, projects: [] };
    throw e;
  }
  return validateRecord(registrySchema, raw, p, SCHEMAS.registry);
}

/**
 * Resolve the target project, in order: explicit `project_root`; a registered id or alias in `project`;
 * the CHIRON_PROJECT_ROOT environment variable; the registry's `default`; and (CLI only, `discover`)
 * the nearest initialized ancestor of the cwd. MCP calls never discover, because the server's cwd is
 * not the editor's workspace.
 */
export async function resolveProject(rt: Runtime, sel: { project_root?: string | undefined; project?: string | undefined }, opts: { discover: boolean }): Promise<Project> {
  if (sel.project_root) return loadProject(path.resolve(rt.cwd, sel.project_root));
  if (sel.project) {
    const reg = await readRegistry(rt);
    const hit = reg.projects.find((p) => p.id === sel.project || p.alias === sel.project);
    if (!hit) throw new ChironError("PROJECT_NOT_FOUND", `no registered project: ${sel.project}`, "Register it with chiron_project_register, or pass project_root.");
    return loadProject(hit.root);
  }
  const env = rt.env["CHIRON_PROJECT_ROOT"];
  if (env) return loadProject(path.resolve(rt.cwd, env));
  const reg = await readRegistry(rt);
  if (reg.default) {
    const hit = reg.projects.find((p) => p.alias === reg.default);
    if (hit) return loadProject(hit.root);
  }
  if (opts.discover) {
    const p = await findProjectUp(rt.cwd);
    if (p) return p;
  }
  throw new ChironError(
    "NO_PROJECT",
    opts.discover ? `no project selected and no ${CHIRON_DIR}/project.yaml found above ${rt.cwd}` : "no project selected: pass project_root (absolute path) or a registered project id/alias",
    "Chiron never guesses the workspace from the server's working directory. Ask the user which folder to use, or set a default with chiron_project_register (default: true) or CHIRON_PROJECT_ROOT.",
  );
}

/** Tools a remote transport never serves: creating a project would pick a directory on this machine for the caller. */
export const NOT_SERVED_REMOTELY: readonly string[] = ["chiron_project_init"];

/**
 * Over a remote transport (`rt.servedRoots` set), a caller may name only the projects this machine already serves:
 * the registered ones and those given at server start. It runs before the tool touches the project, and a path
 * outside the list gets the same answer whether it exists or not, so nothing about this machine's disk leaks.
 */
export async function assertServed(rt: Runtime, tool: string, a: { project_root?: unknown }): Promise<void> {
  if (!rt.servedRoots) return;
  const hint = "Initialize or register the project on this machine (chiron init <dir>, chiron project-register <dir>), or start the server with --project <dir>.";
  if (NOT_SERVED_REMOTELY.includes(tool)) throw new ChironError("NOT_SERVED", `${tool} is not served over a remote transport`, hint);
  if (typeof a.project_root !== "string") return;
  const want = path.resolve(rt.cwd, a.project_root);
  const reg = await readRegistry(rt);
  const served = new Set([...rt.servedRoots, ...reg.projects.map((p) => p.root)].map((r) => path.resolve(r)));
  // Registered roots are real paths; a caller may name one through a symlinked prefix (macOS /var is /private/var).
  if (served.has(want) || served.has(await fsp.realpath(want).catch(() => ""))) return;
  throw new ChironError("NOT_SERVED", "project_root is not a project this server serves", hint);
}

/**
 * Interpret a CLI `--project` value. It is a path when it contains a separator, starts with `.` or `~`, or
 * names an existing directory; otherwise a registered id or alias. A bare name that is both an existing
 * directory and a registered alias is ambiguous and rejected rather than guessed.
 */
export async function projectSelector(rt: Runtime, sel: string): Promise<{ project_root: string } | { project: string }> {
  const expanded = sel === "~" || sel.startsWith("~/") ? path.join(os.homedir(), sel.slice(1)) : sel;
  if (/[\\/]/.test(sel) || sel.startsWith(".") || sel.startsWith("~")) return { project_root: expanded };
  const isDir = await fsp.stat(path.resolve(rt.cwd, sel)).then((s) => s.isDirectory(), () => false);
  const reg = await readRegistry(rt);
  const registered = reg.projects.some((p) => p.id === sel || p.alias === sel);
  if (isDir && registered) {
    throw new ChironError("AMBIGUOUS_PROJECT", `--project ${sel} is both a directory and a registered project`, `Use ./${sel} for the directory, or the project id for the registered one.`);
  }
  return isDir ? { project_root: sel } : { project: sel };
}

/** Create the files a project needs that are missing. Never overwrites anything. */
async function ensureLayout(root: string): Promise<void> {
  await ensureDir(root, CHIRON_DIR);
  for (const d of SUBDIRS) await ensureDir(root, `${CHIRON_DIR}/${d}`);
  const keep = (rel: string, text: string) => createTextExclusive(path.join(root, CHIRON_DIR, rel), text).catch(() => undefined);
  await keep(".gitignore", "# rebuildable or transient\ncache/\n*.lock\n");
  await keep(".gitattributes", GITATTRIBUTES);
  await keep("competencies.yaml", `# Competencies this project tracks. Edit freely; comments are preserved.\nschema: ${SCHEMAS.competencies}\ncompetencies: {}\n`);
}

export type InitResult = { project: Project; created: boolean; differs?: string[]; timezone_source?: ZoneSource };

/** Settings a new project starts with; only the zone varies. */
export const defaultSettings = (timezone: string) => ({ timezone, day_starts_at: "04:00", snapshot_max_file_mb: 20, snapshot_max_total_mb: 200, stale_activity_days: 14 });

/** The zone a new project records: the one given (checked), else the detected one. */
function initZone(rt: Runtime, given: string | undefined): { timezone: string; source: ZoneSource } {
  if (given === undefined) return detectTimezone(rt.env);
  if (!isZone(given)) throw new ChironError("INVALID_INPUT", `unknown timezone: ${given}`, "Pass an IANA zone such as Europe/Madrid or America/Bogota.");
  return { timezone: given, source: "given" };
}

/**
 * Initialize `.chiron/` in an existing directory. Idempotent: on an initialized project it changes nothing
 * except adding missing directories and support files, and reports which requested fields differ.
 */
export async function initProject(rt: Runtime, input: { project_root: string; name: string; objective: string; timezone?: string | undefined }): Promise<InitResult> {
  const zone = initZone(rt, input.timezone);
  const target = path.resolve(rt.cwd, input.project_root);
  if (!(await isDir(target))) throw new ChironError("PROJECT_NOT_FOUND", `init target is not an existing directory: ${target}`, "Chiron does not create the working folder; create it first.");
  const root = await fsp.realpath(target);
  try { await fsp.access(root, (await import("node:fs")).constants.W_OK); } catch { throw new ChironError("IO_ERROR", `directory is not writable: ${root}`); }
  const marker = path.join(root, CHIRON_DIR, "project.yaml");
  const exists = await fsp.lstat(marker).then(() => true, (e: NodeJS.ErrnoException) => { if (e.code === "ENOENT") return false; throw e; });
  if (exists) {
    const project = await loadProject(root);
    await ensureLayout(root);
    const differs = (["name", "objective"] as const).filter((k) => project.meta[k] !== input[k]);
    return { project, created: false, ...(differs.length ? { differs } : {}) };
  }
  await ensureLayout(root);
  const meta: ProjectMeta = { schema: SCHEMAS.project, id: newId(PREFIX.project, rt.clock), name: input.name, objective: input.objective, created_at: iso(rt.clock.now()),
    settings: defaultSettings(zone.timezone) };
  await createTextExclusive(marker, stringifyYaml(meta)); // written last: its presence marks a complete init
  return { project: { root, meta }, created: true, timezone_source: zone.source };
}

async function writeRegistry(rt: Runtime, reg: Registry): Promise<void> {
  const dir = configDirOf(rt);
  await fsp.mkdir(dir, { recursive: true });
  await atomicWriteText(registryPath(rt), stringifyYaml(reg));
}

export async function registerProject(rt: Runtime, root: string, alias?: string, makeDefault = false): Promise<{ id: string; alias: string; root: string; registry_path: string; default: boolean }> {
  const p = await loadProject(path.resolve(rt.cwd, root));
  const al = alias ?? (p.meta.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "project");
  await fsp.mkdir(configDirOf(rt), { recursive: true });
  return withLock(path.join(configDirOf(rt), "projects.lock"), async () => {
    const reg = await readRegistry(rt);
    const clash = reg.projects.find((x) => x.alias === al && x.id !== p.meta.id);
    if (clash) throw new ChironError("DUPLICATE_ID", `alias already used by another project: ${al}`, "Pass a different alias.");
    const rest = reg.projects.filter((x) => x.id !== p.meta.id);
    rest.push({ id: p.meta.id, alias: al, root: p.root });
    const def = makeDefault ? al : reg.default;
    await writeRegistry(rt, { ...reg, projects: rest, ...(def ? { default: def } : {}) });
    return { id: p.meta.id, alias: al, root: p.root, registry_path: registryPath(rt), default: def === al };
  });
}

export async function unregisterProject(rt: Runtime, project: string): Promise<{ removed: boolean }> {
  await fsp.mkdir(configDirOf(rt), { recursive: true });
  return withLock(path.join(configDirOf(rt), "projects.lock"), async () => {
    const reg = await readRegistry(rt);
    const rest = reg.projects.filter((x) => x.id !== project && x.alias !== project);
    if (rest.length === reg.projects.length) return { removed: false };
    const { default: def, ...others } = reg;
    await writeRegistry(rt, { ...others, projects: rest, ...(def && rest.some((x) => x.alias === def) ? { default: def } : {}) });
    return { removed: true };
  });
}

export interface SettingsPatch {
  timezone?: string | undefined; day_starts_at?: string | undefined; runner_prefix?: string | undefined;
  difficulty_start?: number | undefined; difficulty_rise_after?: number | undefined; difficulty_fall_after?: number | undefined;
}
/**
 * Change the project's settings in place (project.yaml is rewritten under a lock, then re-read and validated).
 * Fields left out keep their value; a project created before settings existed gets the defaults first.
 */
export async function updateSettings(rt: Runtime, project: Project, patch: SettingsPatch): Promise<{ settings: ProjectMeta["settings"]; changed: string[] }> {
  if (patch.timezone !== undefined && !isZone(patch.timezone)) throw new ChironError("INVALID_INPUT", `unknown timezone: ${patch.timezone}`, "Pass an IANA zone such as Europe/Madrid or America/Bogota.");
  const marker = path.join(project.root, CHIRON_DIR, "project.yaml");
  return withLock(marker + ".lock", async () => {
    const { meta } = await loadProject(project.root);
    const before = meta.settings ?? defaultSettings("UTC");
    const given = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
    const settings = { ...before, ...given };
    const changed = Object.keys(given).filter((k) => before[k as keyof typeof before] !== settings[k as keyof typeof settings]);
    if (!changed.length && meta.settings) return { settings: meta.settings, changed };
    const next = validateRecord(projectSchema, { ...meta, settings }, marker, SCHEMAS.project);
    await atomicWriteText(marker, stringifyYaml(next));
    return { settings: (await loadProject(project.root)).meta.settings, changed };
  });
}
