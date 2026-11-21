import { z } from "zod";
import { ChironError } from "../core/errors.js";
import type { Tool } from "./common.js";
import { ITEM_TOOLS } from "./tools-items.js";
import { LAB_TOOLS } from "./tools-labs.js";
import { OVERVIEW_TOOLS } from "./tools-overview.js";
import { PROGRESS_TOOLS } from "./tools-progress.js";
import { PROJECT_TOOLS } from "./tools-project.js";
import { SELF_REPORT_TOOLS } from "./tools-self-report.js";
import { STUDY_TOOLS } from "./tools-study.js";

export type { Annotations, InvokeOpts, Tool } from "./common.js";
import type { InvokeOpts } from "./common.js";
import { assertServed, type Runtime } from "../storage/project.js";

export const TOOLS: Tool[] = [...PROJECT_TOOLS, ...STUDY_TOOLS, ...SELF_REPORT_TOOLS, ...ITEM_TOOLS, ...LAB_TOOLS, ...PROGRESS_TOOLS, ...OVERVIEW_TOOLS];

export type Outcome = { ok: true; data: unknown } | { ok: false; error: { code: string; message: string; hint?: string } };

export function findTool(name: string): Tool | undefined { return TOOLS.find((t) => t.name === name); }

export async function invoke(rt: Runtime, name: string, raw: unknown, opts: InvokeOpts): Promise<Outcome> {
  const t = findTool(name);
  if (!t) return { ok: false, error: { code: "NOT_FOUND", message: `unknown tool ${name}` } };
  try {
    const parsed = z.object(t.shape).strict().safeParse(raw ?? {});
    if (!parsed.success) throw new ChironError("INVALID_INPUT", parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; "));
    await assertServed(rt, t.name, parsed.data);
    return { ok: true, data: boundProblems(await t.run(rt, parsed.data, opts)) };
  } catch (e) {
    if (e instanceof ChironError) return { ok: false, error: { code: e.code, message: e.message, ...(e.hint ? { hint: e.hint } : {}) } };
    return { ok: false, error: { code: "IO_ERROR", message: e instanceof Error ? e.message : String(e) } };
  }
}

/** Problem files listed in one output; the rest are counted. A folder of corrupt files must not flood the agent's context. */
export const MAX_PROBLEMS = 20;

/** Keep the first MAX_PROBLEMS entries of a top-level `problems` list and report the full count in `problems_total`. */
export function boundProblems(data: unknown): unknown {
  if (!data || typeof data !== "object" || Array.isArray(data)) return data;
  const p = (data as { problems?: unknown }).problems;
  if (!Array.isArray(p) || p.length <= MAX_PROBLEMS) return data;
  return { ...data, problems: p.slice(0, MAX_PROBLEMS), problems_total: p.length };
}
