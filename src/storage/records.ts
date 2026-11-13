import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { z } from "zod";
import { iso } from "../core/clock.js";
import { ChironError } from "../core/errors.js";
import { deepFreeze } from "../core/freeze.js";
import { CHIRON_DIR, LEGACY_SCHEMAS, SCHEMAS, VERSION } from "../core/version.js";
import {
  activityCloseSchema, activityFromV1, activitySchema, activityV1Schema, assessmentFromV1, assessmentSchema, assessmentV1Schema,
  attemptFromV1, attemptSchema, attemptSupersedeSchema, attemptV1Schema, evidenceSchema, goalSchema, labSchema, hintSchema, itemSchema, rediscoverySchema,
  reviewFromV1, reviewSchema, reviewV1Schema, sessionEndSchema, sessionSchema,
} from "../domain/schema.js";
import { createTextExclusive, ensureDir, resolveInside } from "./fsafe.js";
import { indexFor, type RecordIndex } from "./index-cache.js";
import type { Project, Runtime } from "./project.js";
import { readYamlFile, stringifyYaml } from "./yaml.js";

export interface Ctx { rt: Runtime; project: Project }
export interface Problem { file: string; code: string; message: string }

interface KindSpec {
  dir: string;
  schema: z.ZodTypeAny;
  tag: string;
  /** Older versions that are still read, each with an adapter to the current shape. Never written. */
  legacy?: { tag: string; schema: z.ZodTypeAny; adapt: (x: never) => unknown };
}

/** Every record kind: one immutable YAML file per record under `.chiron/<dir>/`. */
export const KINDS = {
  activity: { dir: "activities", schema: activitySchema, tag: SCHEMAS.activity, legacy: { tag: LEGACY_SCHEMAS.activity, schema: activityV1Schema, adapt: activityFromV1 } },
  attempt: { dir: "attempts", schema: attemptSchema, tag: SCHEMAS.attempt, legacy: { tag: LEGACY_SCHEMAS.attempt, schema: attemptV1Schema, adapt: attemptFromV1 } },
  assessment: { dir: "assessments", schema: assessmentSchema, tag: SCHEMAS.assessment, legacy: { tag: LEGACY_SCHEMAS.assessment, schema: assessmentV1Schema, adapt: assessmentFromV1 } },
  review: { dir: "reviews", schema: reviewSchema, tag: SCHEMAS.review, legacy: { tag: LEGACY_SCHEMAS.review, schema: reviewV1Schema, adapt: reviewFromV1 } },
  rediscovery: { dir: "rediscoveries", schema: rediscoverySchema, tag: SCHEMAS.rediscovery },
  goal: { dir: "goals", schema: goalSchema, tag: SCHEMAS.goal },
  session: { dir: "sessions", schema: sessionSchema, tag: SCHEMAS.session },
  session_end: { dir: "sessions", schema: sessionEndSchema, tag: SCHEMAS.session_end },
  item: { dir: "items", schema: itemSchema, tag: SCHEMAS.item },
  hint: { dir: "hints", schema: hintSchema, tag: SCHEMAS.hint },
  activity_close: { dir: "activities", schema: activityCloseSchema, tag: SCHEMAS.activity_close },
  attempt_supersede: { dir: "attempts", schema: attemptSupersedeSchema, tag: SCHEMAS.attempt_supersede },
  lab: { dir: "labs", schema: labSchema, tag: SCHEMAS.lab },
  evidence: { dir: "evidence", schema: evidenceSchema, tag: SCHEMAS.evidence },
} satisfies Record<string, KindSpec>;
export type Kind = keyof typeof KINDS;
export type RecordOf<K extends Kind> = z.infer<(typeof KINDS)[K]["schema"]>;

/**
 * Records that annotate another record share its directory with a suffix, so the original file is never
 * rewritten: `<activity>.close.<id>.yaml`, `<attempt>.supersede.<id>.yaml`, `<session>.end.<id>.yaml`. The
 * annotation's own id in the name lets two writers annotate the same record without colliding; files written before
 * that (`<owner>.<suffix>.yaml`) are still read. `loadState` keeps one annotation per owner.
 */
const SUFFIX: Partial<Record<Kind, string>> = { activity_close: ".close", attempt_supersede: ".supersede", session_end: ".end" };
/** What a file name promises: the owner id it must match and, for a per-writer annotation, the record's own id. */
const fileId = (kind: Kind, name: string): { owner: string; id?: string } | undefined => {
  const base = name.slice(0, -5);
  const suf = SUFFIX[kind];
  if (!suf) return base.includes(".") ? undefined : { owner: base };
  if (base.endsWith(suf)) return { owner: base.slice(0, -suf.length) };
  const at = base.indexOf(`${suf}.`);
  if (at <= 0) return undefined;
  const id = base.slice(at + suf.length + 1);
  return id && !id.includes(".") ? { owner: base.slice(0, at), id } : undefined;
};
/** The id a file name must match: the record's own id, or for a suffix record the record it annotates. */
const ownerId = (kind: Kind, rec: Record<string, unknown>): string =>
  String(kind === "activity_close" ? rec["activity_id"] : kind === "attempt_supersede" ? rec["attempt_id"] : kind === "session_end" ? rec["session_id"] : rec["id"]);

/** Validate a parsed document of `kind`, reading legacy versions through their adapter. */
export function decode<K extends Kind>(kind: K, raw: unknown, label: string): RecordOf<K> {
  const k: KindSpec = KINDS[kind];
  const t = raw && typeof raw === "object" ? (raw as Record<string, unknown>)["schema"] : undefined;
  const spec = t === k.tag ? { schema: k.schema, adapt: (x: unknown) => x } : k.legacy && t === k.legacy.tag ? { schema: k.legacy.schema, adapt: k.legacy.adapt as (x: unknown) => unknown } : undefined;
  if (!spec) {
    throw new ChironError("UNSUPPORTED_SCHEMA", `${label}: schema ${JSON.stringify(t)} is not supported (expected ${k.tag})`, "Upgrade Chiron or leave this file untouched; it was not modified.");
  }
  const r = spec.schema.safeParse(raw);
  if (!r.success) throw new ChironError("CORRUPT_RECORD", `${label}: ${r.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ")}`);
  return spec.adapt(r.data) as RecordOf<K>;
}

/**
 * Decoded records keyed by the parsed YAML they came from (§15.2). The record index hands out the same parsed object
 * until the file's (mtime, size) changes, so an unchanged file is validated once per process. Shared records are
 * frozen: a caller that tried to modify one would otherwise change every later read.
 */
const decoded = new WeakMap<object, Map<Kind, unknown>>();
/** A process-unique number per shared record: two loads that return the same serials returned the same records. */
const serials = new WeakMap<object, number>();
let lastSerial = 0;
export const recordSerial = (rec: object): number | undefined => serials.get(rec);
function decodeShared<K extends Kind>(kind: K, raw: unknown, label: string): RecordOf<K> {
  if (!raw || typeof raw !== "object") return decode(kind, raw, label);
  let byKind = decoded.get(raw);
  const hit = byKind?.get(kind);
  if (hit) return hit as RecordOf<K>;
  const rec = deepFreeze(decode(kind, raw, label));
  if (rec && typeof rec === "object") serials.set(rec, ++lastSerial);
  if (!byKind) decoded.set(raw, (byKind = new Map()));
  byKind.set(kind, rec);
  return rec;
}

/**
 * Append one line to the month's audit log. Best effort: the record itself is the source of truth. A log whose last
 * line lacks its newline (cut short, or edited by hand) gets one first, so the new line never joins it and union
 * merges keep working line by line.
 */
export async function audit(ctx: Ctx, action: string, id: string): Promise<void> {
  const at = iso(ctx.rt.clock.now());
  const line = JSON.stringify({ at, action, id, tool_version: VERSION, ...(ctx.rt.host ? { host: ctx.rt.host } : {}) }) + "\n";
  try {
    const dir = await ensureDir(ctx.project.root, `${CHIRON_DIR}/audit`);
    const file = path.join(dir, `${at.slice(0, 7)}.jsonl`);
    await fs.appendFile(file, (await endsOpen(file)) ? `\n${line}` : line);
  } catch { /* never fail a write because the log could not be appended */ }
}
/** True when the file exists, is not empty and its last byte is not a newline. */
async function endsOpen(file: string): Promise<boolean> {
  const fh = await fs.open(file, "r").catch(() => undefined);
  if (!fh) return false;
  try {
    const { size } = await fh.stat();
    if (size === 0) return false;
    const b = Buffer.alloc(1);
    await fh.read(b, 0, 1, size - 1);
    return b[0] !== 0x0a;
  } finally { await fh.close(); }
}

/** Create a record exclusively (never overwrites), then re-read and validate it to prove it persisted. */
export async function persist<K extends Kind>(ctx: Ctx, kind: K, rec: RecordOf<K>): Promise<RecordOf<K>> {
  const k = KINDS[kind];
  const owner = ownerId(kind, rec as Record<string, unknown>);
  const suf = SUFFIX[kind];
  const rel = `${CHIRON_DIR}/${k.dir}/${owner}${suf ? `${suf}.${(rec as { id: string }).id}` : ""}.yaml`;
  const check = k.schema.safeParse(rec); // fail before touching disk
  if (!check.success) throw new ChironError("INVALID_INPUT", check.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; "));
  const parsed = check.data as RecordOf<K>;
  await ensureDir(ctx.project.root, `${CHIRON_DIR}/${k.dir}`);
  const abs = await resolveInside(ctx.project.root, rel);
  await createTextExclusive(abs, stringifyYaml(parsed));
  const back = decode(kind, await readYamlFile(abs, rel), rel);
  if ((back as { id: string }).id !== (rec as { id: string }).id) throw new ChironError("IO_ERROR", `persisted record did not verify: ${rel}`);
  await audit(ctx, `${kind}.create`, (rec as { id: string }).id);
  return back;
}

/**
 * Read every record of a kind. Bad files become problems, never exceptions: one corrupt file must not hide the rest.
 * Parsed YAML comes from the record index (§15.2) when a file is unchanged; validation always runs. Pass `idx` to
 * share one index across several kinds and flush it once; without it the index is flushed here.
 */
export async function listKind<K extends Kind>(ctx: Ctx, kind: K, idx?: RecordIndex): Promise<{ records: RecordOf<K>[]; problems: Problem[] }> {
  const k = KINDS[kind];
  const dirRel = `${CHIRON_DIR}/${k.dir}`;
  const dir = await resolveInside(ctx.project.root, dirRel);
  const records: RecordOf<K>[] = [];
  const problems: Problem[] = [];
  let names: string[] = [];
  try { names = (await fs.readdir(dir)).filter((n) => n.endsWith(".yaml")).sort(); } catch { return { records, problems }; }
  const index = idx ?? (await indexFor(ctx.project.root));
  index.prune(dirRel, names);
  const files = names.flatMap((n) => { const expect = fileId(kind, n); return expect === undefined ? [] : [{ n, expect }]; });
  const results = await Promise.all(files.map(async ({ n, expect }) => {
    const rel = `${dirRel}/${n}`;
    try {
      const rec = decodeShared(kind, await index.read(path.join(dir, n), rel), rel) as Record<string, unknown>;
      if (ownerId(kind, rec) !== expect.owner || (expect.id !== undefined && rec["id"] !== expect.id)) throw new ChironError("CORRUPT_RECORD", `${rel}: id ${expect.id !== undefined ? String(rec["id"]) : ownerId(kind, rec)} does not match the file name`);
      if (rec["project_id"] !== ctx.project.meta.id) throw new ChironError("CORRUPT_RECORD", `${rel}: belongs to another project (${String(rec["project_id"])})`);
      return { rec: rec as RecordOf<K> };
    } catch (e) {
      return { problem: { file: rel, code: e instanceof ChironError ? e.code : "IO_ERROR", message: e instanceof Error ? e.message : String(e) } };
    }
  }));
  for (const r of results) {
    if (r.rec) records.push(r.rec);
    else if (r.problem) problems.push(r.problem);
  }
  if (!idx) await index.flush();
  return { records, problems };
}

