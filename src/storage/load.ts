import { indexFor } from "./index-cache.js";
import { listKind, type Ctx, type Kind, type Problem, type RecordOf } from "./records.js";

const at = (x: Record<string, unknown>): number =>
  Date.parse(String(x["assessed_at"] ?? x["given_at"] ?? x["closed_at"] ?? x["ended_at"] ?? x["started_at"] ?? x["created_at"] ?? ""));
const byTime = <X>(xs: X[]): X[] => xs.sort((p, q) => at(p as Record<string, unknown>) - at(q as Record<string, unknown>));

export type Loaded = { [K in Kind as `${K}s`]: RecordOf<K>[] } & {
  /** Attempts withdrawn by an attempt_supersede record: excluded from `attempts` and from every read model. */
  supersededAttempts: Set<string>;
  problems: Problem[];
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
    out[`${k}s`] = byTime([...l.records]);
    out.problems.push(...l.problems);
  }
  const loaded = out as unknown as Loaded;
  loaded.supersededAttempts = new Set(loaded.attempt_supersedes.map((s) => s.attempt_id));
  loaded.attempts = loaded.attempts.filter((a) => !loaded.supersededAttempts.has(a.id));
  return loaded;
}
