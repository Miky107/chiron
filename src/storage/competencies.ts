import * as fs from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { isMap, parseDocument } from "yaml";
import { ChironError } from "../core/errors.js";
import { CHIRON_DIR, SCHEMAS } from "../core/version.js";
import { validatePrerequisites } from "../domain/rules.js";
import { competenciesFileSchema, competencySchema, type Competency, type ExternalRef, type Importance, type Standard } from "../domain/schema.js";
import { atomicWriteText, resolveInside, withLock } from "./fsafe.js";
import { audit, type Ctx } from "./records.js";
import { validateRecord } from "./yaml.js";

export interface CompetencyInput {
  id: string;
  name: string;
  description?: string | undefined;
  prerequisites?: string[] | undefined;
  importance?: Importance | undefined;
  confusable_with?: string[] | undefined;
  external_refs?: ExternalRef[] | undefined;
  standard?: Standard | undefined;
}
export interface UpsertError { id: string; code: "CYCLE" | "UNKNOWN_PREREQUISITE"; message: string }

const FIELDS = ["name", "description", "prerequisites", "importance", "confusable_with", "external_refs", "standard"] as const;

/**
 * Add or update competencies in competencies.yaml, preserving the user's comments and ordering. Fields left out
 * keep their current value. In batch form an entry whose prerequisites are unknown, or that would close a
 * prerequisite cycle, is skipped and reported; the rest are written (LEARNING_SCIENCE.md §10: prerequisites gate
 * new material, so the graph must stay acyclic). The single form keeps its original contract: a cycle throws and
 * a forward reference to an undefined prerequisite is allowed with a warning.
 */
export async function upsertCompetencies(ctx: Ctx, entries: CompetencyInput[], opts: { dryRun?: boolean; single?: boolean } = {}) {
  const rel = `${CHIRON_DIR}/competencies.yaml`;
  const abs = await resolveInside(ctx.project.root, rel);
  return withLock(abs + ".lock", async () => {
    const text = await fs.readFile(abs, "utf8").catch(() => `schema: ${SCHEMAS.competencies}\ncompetencies: {}\n`);
    const doc = parseDocument(text, { schema: "core", uniqueKeys: true });
    if (doc.errors.length) throw new ChironError("CORRUPT_RECORD", `${rel}: invalid YAML (${doc.errors[0]!.message})`);
    if (doc.getIn(["schema"]) !== SCHEMAS.competencies) throw new ChironError("UNSUPPORTED_SCHEMA", `${rel}: unsupported schema`);
    const current: Record<string, Competency> = validateRecord(competenciesFileSchema, doc.toJS(), rel, SCHEMAS.competencies).competencies;

    const ids = entries.map((e) => e.id);
    const dup = ids.find((id, i) => ids.indexOf(id) !== i);
    if (dup) throw new ChironError("INVALID_INPUT", `competency ${dup} is listed twice`);
    const batchIds = new Set(ids);
    const next: Record<string, Competency> = { ...current };
    const added: string[] = [], changed: string[] = [], unchanged: string[] = [], errors: UpsertError[] = [], warnings: string[] = [];

    for (const e of entries) {
      const unknown = (e.prerequisites ?? []).filter((p) => !current[p] && !batchIds.has(p));
      if (unknown.length && !opts.single) {
        errors.push({ id: e.id, code: "UNKNOWN_PREREQUISITE", message: `prerequisites not defined: ${unknown.join(", ")}` });
        continue;
      }
      const prev = current[e.id];
      const given = Object.fromEntries(FIELDS.filter((f) => e[f] !== undefined).map((f) => [f, e[f]]));
      const merged = competencySchema.parse({ ...(prev ?? {}), ...given });
      const before = next[e.id];
      next[e.id] = merged;
      try {
        validatePrerequisites(next);
      } catch (err) {
        if (opts.single) throw err;
        if (before) next[e.id] = before; else delete next[e.id];
        errors.push({ id: e.id, code: "CYCLE", message: (err as Error).message });
        continue;
      }
      if (prev && isDeepStrictEqual(prev, merged)) { unchanged.push(e.id); continue; }
      (prev ? changed : added).push(e.id);
      if (prev) for (const f of FIELDS) { if (f in given) doc.setIn(["competencies", e.id, f], doc.createNode(given[f])); }
      else doc.setIn(["competencies", e.id], doc.createNode(Object.fromEntries(FIELDS.filter((f) => f in given || f === "prerequisites").map((f) => [f, merged[f]]))));
      if (unknown.length) warnings.push(`prerequisites not yet defined: ${unknown.join(", ")} (define them so progress can check them)`);
    }
    // An entry may name a prerequisite defined later in the same batch that was itself rejected.
    for (const id of [...added, ...changed]) {
      const gone = next[id]!.prerequisites.filter((p) => !next[p]);
      if (gone.length && !opts.single) warnings.push(`${id}: prerequisites ${gone.join(", ")} were rejected in this batch`);
      const confusable = next[id]!.confusable_with.filter((p) => !next[p]);
      if (confusable.length) warnings.push(`${id}: confusable_with names undefined competencies: ${confusable.join(", ")}`);
    }

    if (!opts.dryRun && (added.length || changed.length)) {
      // The empty file starts as `competencies: {}`; write entries in block style so they stay readable.
      const map = doc.get("competencies", true);
      if (isMap(map) && map.flow) map.flow = false;
      const out = doc.toString({ lineWidth: 0 });
      validateRecord(competenciesFileSchema, parseDocument(out, { schema: "core" }).toJS(), rel, SCHEMAS.competencies);
      await atomicWriteText(abs, out);
      for (const id of added) await audit(ctx, "competency.create", id);
      for (const id of changed) await audit(ctx, "competency.update", id);
    }
    return { added, changed, unchanged, errors, ...(warnings.length ? { warnings } : {}), ...(opts.dryRun ? { dry_run: true } : {}) };
  });
}

/** The original single-competency form; also returns `competency` and `created` for older callers. */
export async function upsertCompetency(ctx: Ctx, id: string, c: Omit<CompetencyInput, "id">) {
  const r = await upsertCompetencies(ctx, [{ ...c, id }], { single: true });
  return { competency: id, created: r.added.includes(id), ...r };
}
