import * as fsp from "node:fs/promises";
import * as path from "node:path";
import { CHIRON_DIR, VERSION } from "../core/version.js";
import { atomicWriteText, ensureDir, sha256Text } from "./fsafe.js";
import { parseYamlText, readYamlFile } from "./yaml.js";

/**
 * The record index (§15.2): `.chiron/cache/index.json` maps each record path to `{mtime_ms, size, sha256, parsed}`.
 * A file is re-parsed only when its `(mtime, size)` changed. The cache is never authoritative: the YAML files are.
 * A missing, corrupt or foreign index is rebuilt silently, and the result of a read never depends on it.
 *
 * One index lives in memory per project root for the life of the process, so a long-running server parses each
 * file once; the copy on disk lets a fresh process (the CLI, a restarted server) skip the YAML parse as well.
 */
export interface IndexEntry { mtime_ms: number; size: number; sha256: string; parsed: unknown }

export const INDEX_SCHEMA = "chiron.index/v1";
export const INDEX_REL = `${CHIRON_DIR}/cache/index.json`;
const MAX_YAML_BYTES = 2 * 1024 * 1024;

export class RecordIndex {
  readonly entries = new Map<string, IndexEntry>();
  /** Bumped whenever an entry is added, replaced or dropped: a key for memoizing derived views. */
  generation = 0;
  private dirty = false;
  private flushing: Promise<void> = Promise.resolve();

  constructor(readonly root: string) {}

  /**
   * The parsed YAML of `abs` (labelled `rel`). Served from the index when the file's mtime and size match;
   * otherwise read, parsed and remembered. Parse errors propagate and are never cached.
   */
  async read(abs: string, rel: string): Promise<unknown> {
    await slots.acquire();
    try { return await this.readNow(abs, rel); } finally { slots.release(); }
  }

  private async readNow(abs: string, rel: string): Promise<unknown> {
    const st = await fsp.stat(abs);
    const hit = this.entries.get(rel);
    if (hit && hit.mtime_ms === st.mtimeMs && hit.size === st.size) return hit.parsed;
    if (st.size > MAX_YAML_BYTES) {
      this.drop(rel);
      return readYamlFile(abs, rel); // throws the size error with its usual wording
    }
    const text = await fsp.readFile(abs, "utf8");
    let parsed: unknown;
    try { parsed = parseYamlText(text, rel); } catch (e) { this.drop(rel); throw e; }
    if (jsonSafe(parsed)) {
      this.entries.set(rel, { mtime_ms: st.mtimeMs, size: st.size, sha256: sha256Text(text), parsed });
      this.touch();
    } else {
      this.drop(rel); // a value JSON cannot round-trip (a non-finite number) is parsed fresh every time
    }
    return parsed;
  }

  /** Forget entries under `dirRel/` whose file names are no longer in `present` (files deleted or renamed). */
  prune(dirRel: string, present: Iterable<string>): void {
    const keep = new Set([...present].map((n) => `${dirRel}/${n}`));
    for (const rel of this.entries.keys()) {
      if (rel.startsWith(`${dirRel}/`) && !rel.slice(dirRel.length + 1).includes("/") && !keep.has(rel)) this.drop(rel);
    }
  }

  /** Write the index to disk if anything changed. Best effort: a read never fails because the cache could not be saved. */
  flush(): Promise<void> {
    if (!this.dirty) return this.flushing;
    this.dirty = false;
    const body = JSON.stringify({ schema: INDEX_SCHEMA, tool_version: VERSION, generation: this.generation, entries: Object.fromEntries(this.entries) });
    this.flushing = this.flushing.then(async () => {
      try {
        await ensureDir(this.root, `${CHIRON_DIR}/cache`);
        await atomicWriteText(path.join(this.root, INDEX_REL), body);
      } catch { /* the cache is optional */ }
    });
    return this.flushing;
  }

  private drop(rel: string): void {
    if (this.entries.delete(rel)) this.touch();
  }
  private touch(): void {
    this.generation++;
    this.dirty = true;
  }
}

/** At most this many record files are read at once across the process: reads overlap without exhausting descriptors. */
const READ_SLOTS = 32;
const slots = (() => {
  let free = READ_SLOTS;
  const waiting: (() => void)[] = [];
  return {
    acquire: (): Promise<void> => (free > 0 ? (free--, Promise.resolve()) : new Promise<void>((r) => waiting.push(r))),
    release: (): void => { const w = waiting.shift(); if (w) w(); else free++; },
  };
})();

const open = new Map<string, Promise<RecordIndex>>();

/** The index for a project root: the in-memory one, else the copy on disk, else an empty one. Never throws. */
export function indexFor(root: string): Promise<RecordIndex> {
  let p = open.get(root);
  if (!p) {
    p = loadIndex(root);
    open.set(root, p);
  }
  return p;
}

/** Drop the in-memory index of `root` (all roots when omitted). The next read reloads it from disk. */
export function forgetIndex(root?: string): void {
  if (root === undefined) open.clear();
  else open.delete(root);
}

async function loadIndex(root: string): Promise<RecordIndex> {
  const idx = new RecordIndex(root);
  try {
    const raw = JSON.parse(await fsp.readFile(path.join(root, INDEX_REL), "utf8")) as Record<string, unknown>;
    // A different Chiron version may parse differently; start over rather than trust it.
    if (raw["schema"] !== INDEX_SCHEMA || raw["tool_version"] !== VERSION) return idx;
    const entries = raw["entries"];
    if (!entries || typeof entries !== "object") return idx;
    for (const [rel, e] of Object.entries(entries as Record<string, unknown>)) {
      if (validEntry(rel, e)) idx.entries.set(rel, e);
    }
    if (typeof raw["generation"] === "number") idx.generation = raw["generation"];
  } catch { /* missing or corrupt: rebuilt as records are read */ }
  return idx;
}

function validEntry(rel: string, e: unknown): e is IndexEntry {
  if (!rel.startsWith(`${CHIRON_DIR}/`) || rel.split("/").includes("..") || !e || typeof e !== "object") return false;
  const x = e as Record<string, unknown>;
  return typeof x["mtime_ms"] === "number" && typeof x["size"] === "number" && typeof x["sha256"] === "string" && "parsed" in x;
}

/** True when JSON.stringify/parse returns an equal value: plain objects, arrays, strings, booleans, null, finite numbers. */
function jsonSafe(v: unknown): boolean {
  if (v === null || typeof v === "string" || typeof v === "boolean") return true;
  if (typeof v === "number") return Number.isFinite(v);
  if (Array.isArray(v)) return v.every(jsonSafe);
  if (typeof v === "object") return Object.getPrototypeOf(v) === Object.prototype && Object.values(v as object).every((x) => x !== undefined && jsonSafe(x));
  return false;
}

/** Summary for `chiron doctor`. */
export async function inspectIndex(root: string): Promise<{ present: boolean; valid: boolean; entries: number; bytes: number; stale_version?: string }> {
  try {
    const text = await fsp.readFile(path.join(root, INDEX_REL), "utf8");
    try {
      const raw = JSON.parse(text) as Record<string, unknown>;
      const ok = raw["schema"] === INDEX_SCHEMA && raw["entries"] && typeof raw["entries"] === "object";
      const n = ok ? Object.keys(raw["entries"] as object).length : 0;
      return { present: true, valid: Boolean(ok), entries: n, bytes: Buffer.byteLength(text), ...(ok && raw["tool_version"] !== VERSION ? { stale_version: String(raw["tool_version"]) } : {}) };
    } catch {
      return { present: true, valid: false, entries: 0, bytes: Buffer.byteLength(text) };
    }
  } catch {
    return { present: false, valid: false, entries: 0, bytes: 0 };
  }
}
