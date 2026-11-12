import * as fs from "node:fs/promises";
import { CHIRON_DIR } from "../core/version.js";
import type { Activity, ArtifactRef, Item } from "../domain/schema.js";
import { resolveInside } from "./fsafe.js";
import { listKind, type Ctx } from "./records.js";
import { liveItems } from "./study.js";

const MAX_TEXT = 256_000;

async function readText(ctx: Ctx, rel: string): Promise<string | undefined> {
  try {
    const abs = await resolveInside(ctx.project.root, rel);
    if ((await fs.stat(abs)).size > MAX_TEXT) return undefined;
    return await fs.readFile(abs, "utf8");
  } catch { return undefined; }
}

/** Text of the captured, in-project artifacts small enough to compare (binary files are skipped by the comparison). */
export async function artifactTexts(ctx: Ctx, refs: ArtifactRef[]): Promise<string[]> {
  const out: string[] = [];
  for (const r of refs) {
    if (r.external || r.bytes > MAX_TEXT) continue;
    const t = await readText(ctx, r.path);
    if (t !== undefined) out.push(t);
  }
  return out;
}

const inside = (dir: string, p: string) => dir === "." || p === dir || p.startsWith(`${dir}/`);

/**
 * Agent-written references the work could have been copied from, found without relying on the caller: the item's
 * rubric reference (or, with no item, those of the activity's competencies), and the reference files of any lab
 * whose folder holds an artifact or that belongs to the item.
 */
export async function referencesFor(ctx: Ctx, items: Item[], activity: Activity, item: Item | undefined, artifacts: ArtifactRef[]): Promise<string[]> {
  const agentRef = (x: Item) => (x.author === "agent" && x.check?.mode === "rubric" ? x.check.reference : undefined);
  const pool = item ? [item] : liveItems(items).filter((x) => activity.competencies.includes(x.competency));
  const refs = pool.map(agentRef).filter((r): r is string => !!r);
  const paths = artifacts.filter((a) => !a.external).map((a) => a.path);
  const labs = (await listKind(ctx, "lab")).records.filter((l) => (item && l.item_id === item.id) || paths.some((p) => inside(l.dir, p)));
  for (const l of labs) {
    for (const f of l.reference_files) {
      const t = await readText(ctx, `${CHIRON_DIR}/labs/${l.id}/reference/${f}`);
      if (t !== undefined) refs.push(t);
    }
  }
  return refs;
}
