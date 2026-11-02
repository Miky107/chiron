import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { Clock } from "../core/clock.js";
import { iso } from "../core/clock.js";
import { ChironError } from "../core/errors.js";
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
}
export interface Project { root: string; meta: ProjectMeta }

export const SUBDIRS = ["activities", "attempts", "assessments", "reviews", "rediscoveries", "exports", "snapshots", "cache"];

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
    if ((e as NodeJS.ErrnoException).code === "ENOENT") throw new ChironError("PROJECT_NOT_FOUND", `not a Chiron project (no ${CHIRON_DIR}/project.yaml): ${real}`, "Initialize it explicitly with chiron_project_init (CLI: chiron init --project <dir>).");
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
 * Resolve the target project for an operation. `discover` (CLI only) allows walking up from the cwd;
 * MCP calls never do, because the server's cwd is not the editor's workspace.
 */
export async function resolveProject(rt: Runtime, sel: { project_root?: string | undefined; project?: string | undefined }, opts: { discover: boolean }): Promise<Project> {
  if (sel.project_root) return loadProject(path.resolve(rt.cwd, sel.project_root));
  if (sel.project) {
    const reg = await readRegistry(rt);
    const hit = reg.projects.find((p) => p.id === sel.project || p.alias === sel.project);
    if (!hit) throw new ChironError("PROJECT_NOT_FOUND", `no registered project: ${sel.project}`, "Register it with chiron_project_register, or pass project_root.");
    return loadProject(hit.root);
  }
  if (opts.discover) {
    const p = await findProjectUp(rt.cwd);
    if (p) return p;
    throw new ChironError("PROJECT_NOT_FOUND", `no ${CHIRON_DIR}/project.yaml found above ${rt.cwd}`, "Pass --project <dir>, run inside an initialized project, or initialize one explicitly.");
  }
  throw new ChironError("PROJECT_REQUIRED", "this operation needs project_root (absolute path) or a registered project id/alias", "Chiron never guesses the workspace from the server's working directory. Ask the user which folder to use.");
}

export async function initProject(rt: Runtime, input: { project_root: string; name: string; objective: string }): Promise<{ project: Project; created: true }> {
  const target = path.resolve(rt.cwd, input.project_root);
  if (!(await isDir(target))) throw new ChironError("PROJECT_NOT_FOUND", `init target is not an existing directory: ${target}`, "Chiron does not create the working folder; create it first.");
  const root = await fsp.realpath(target);
  try { await fsp.access(root, (await import("node:fs")).constants.W_OK); } catch { throw new ChironError("IO_ERROR", `directory is not writable: ${root}`); }
  const marker = path.join(root, CHIRON_DIR, "project.yaml");
  try {
    await fsp.lstat(marker);
    throw new ChironError("PROJECT_EXISTS", `already initialized: ${root}`, "Nothing was changed.");
  } catch (e) {
    if (e instanceof ChironError) throw e;
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  await ensureDir(root, CHIRON_DIR);
  for (const d of SUBDIRS) await ensureDir(root, `${CHIRON_DIR}/${d}`);
  const meta: ProjectMeta = { schema: SCHEMAS.project, id: newId(PREFIX.project, rt.clock), name: input.name, objective: input.objective, created_at: iso(rt.clock.now()) };
  const gi = path.join(root, CHIRON_DIR, ".gitignore");
  await createTextExclusive(gi, "# rebuildable or transient\ncache/\n*.lock\n").catch(() => undefined);
  const comp = path.join(root, CHIRON_DIR, "competencies.yaml");
  await createTextExclusive(comp, `# Competencies this project tracks. Edit freely; comments are preserved.\nschema: ${SCHEMAS.competencies}\ncompetencies: {}\n`).catch(() => undefined);
  await createTextExclusive(marker, stringifyYaml(meta)); // written last: its presence marks a complete init
  await createTextExclusive(path.join(root, CHIRON_DIR, "audit.jsonl"), "").catch(() => undefined);
  return { project: { root, meta }, created: true };
}

async function writeRegistry(rt: Runtime, reg: Registry): Promise<void> {
  const dir = configDirOf(rt);
  await fsp.mkdir(dir, { recursive: true });
  await atomicWriteText(registryPath(rt), stringifyYaml(reg));
}

export async function registerProject(rt: Runtime, root: string, alias?: string): Promise<{ id: string; alias: string; root: string; registry_path: string }> {
  const p = await loadProject(path.resolve(rt.cwd, root));
  const al = alias ?? (p.meta.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "project");
  await fsp.mkdir(configDirOf(rt), { recursive: true });
  return withLock(path.join(configDirOf(rt), "projects.lock"), async () => {
    const reg = await readRegistry(rt);
    const clash = reg.projects.find((x) => x.alias === al && x.id !== p.meta.id);
    if (clash) throw new ChironError("DUPLICATE_ID", `alias already used by another project: ${al}`, "Pass a different alias.");
    const rest = reg.projects.filter((x) => x.id !== p.meta.id);
    rest.push({ id: p.meta.id, alias: al, root: p.root });
    await writeRegistry(rt, { ...reg, projects: rest });
    return { id: p.meta.id, alias: al, root: p.root, registry_path: registryPath(rt) };
  });
}

export async function unregisterProject(rt: Runtime, project: string): Promise<{ removed: boolean }> {
  await fsp.mkdir(configDirOf(rt), { recursive: true });
  return withLock(path.join(configDirOf(rt), "projects.lock"), async () => {
    const reg = await readRegistry(rt);
    const rest = reg.projects.filter((x) => x.id !== project && x.alias !== project);
    if (rest.length === reg.projects.length) return { removed: false };
    await writeRegistry(rt, { ...reg, projects: rest });
    return { removed: true };
  });
}
