import { createHash } from "node:crypto";
import { indexFor } from "./index-cache.js";
import { listKind, recordSerial, type Ctx, type Kind, type Problem, type RecordOf } from "./records.js";

const at = (x: Record<string, unknown>): number =>
  Date.parse(String(x["assessed_at"] ?? x["given_at"] ?? x["closed_at"] ?? x["ended_at"] ?? x["started_at"] ?? x["created_at"] ?? ""));
/** Stable sort by timestamp, parsing each timestamp once. */
const byTime = <X>(xs: readonly X[]): X[] =>
  xs.map((x, i) => ({ x, t: at(x as Record<string, unknown>), i })).sort((p, q) => p.t - q.t || p.i - q.i).map((e) => e.x);

export type Loaded = { [K in Kind as `${K}s`]: RecordOf<K>[] } & {
  /** Attempts withdrawn by an attempt_supersede record: excluded from `attempts` and from every read model. */
  supersededAttempts: Set<string>;
  problems: Problem[];
  /**
   * Identifies the exact records returned, for memoizing what is derived from them (§15.2): two loads with the same
   * tag returned the same record objects. A record the index cannot keep is decoded afresh on every read, so a load
   * that includes one never repeats a tag. Undefined only if a record somehow has no identity.
   */
  index_tag?: string;
};

const ALL: Kind[] = ["activity", "attempt", "assessment", "review", "rediscovery", "goal", "session", "session_end", "item", "hint", "activity_close", "attempt_supersede", "lab", "evidence"];

/**
 * Read the record kinds an operation needs (all by default), sorted by time. Linear in the number of records;
 * unchanged files are served from the record index, which is flushed once per load.
 */
export async function loadState(ctx: Ctx, only: Kind[] = ALL): Promise<Loaded> {
  const kinds = new Set<Kind>(only);
  if (kinds.has("attempt")) kinds.add("attempt_supersede");
  const idx = await indexFor(ctx.project.root);
  const lists = await Promise.all(ALL.map(async (k) => [k, kinds.has(k) ? await listKind(ctx, k, idx) : { records: [], problems: [] }] as const));
  await idx.flush();
  const out = { problems: [] as Problem[] } as unknown as Record<string, unknown> & { problems: Problem[] };
  for (const [k, l] of lists) {
    out[`${k}s`] = byTime(l.records);
    out.problems.push(...l.problems);
  }
  const loaded = out as unknown as Loaded;
  loaded.supersededAttempts = new Set(loaded.attempt_supersedes.map((s) => s.attempt_id));
  loaded.attempts = loaded.attempts.filter((a) => !loaded.supersededAttempts.has(a.id));
  const tag = recordSetTag(lists.flatMap(([, l]) => l.records as object[]));
  if (tag !== undefined) loaded.index_tag = `${[...kinds].sort().join(",")}|${tag}`;
  return loaded;
}

/** A digest of the record serials in load order, or undefined if any record has none. */
function recordSetTag(records: object[]): string | undefined {
  const ids = new Float64Array(records.length);
  for (let i = 0; i < records.length; i++) {
    const s = recordSerial(records[i]!);
    if (s === undefined) return undefined;
    ids[i] = s;
  }
  return `${records.length}:${createHash("sha256").update(ids).digest("base64url")}`;
}
