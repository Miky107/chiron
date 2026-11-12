import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { expect } from "vitest";
import { fixedClock, type Clock } from "../../src/core/clock.js";
import { invoke } from "../../src/tools/registry.js";
import type { Runtime } from "../../src/storage/project.js";

/** A temporary project driven through the same tool surface the MCP server and CLI use, with a movable clock. */
export interface Harness {
  dir: string;
  rt: Runtime;
  /** Set the clock to `start` + `days` days (fractional allowed). */
  at(days: number): void;
  call(name: string, args?: Record<string, unknown>): Promise<{ ok: boolean; data?: any; error?: any }>;
  data(name: string, args?: Record<string, unknown>): Promise<any>;
  error(name: string, args?: Record<string, unknown>): Promise<{ code: string; message: string }>;
}

export async function harness(start = "2026-03-02T10:00:00.000Z"): Promise<Harness> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "chiron-h-"));
  let clock: Clock = fixedClock(start);
  const rt: Runtime = { clock: { now: () => clock.now() }, env: {}, cwd: os.tmpdir(), configDir: await fs.mkdtemp(path.join(os.tmpdir(), "chiron-cfg-")), platform: "darwin" };
  const call = (name: string, args: Record<string, unknown> = {}) => invoke(rt, name, { project_root: dir, ...args }, { discover: false }) as Promise<any>;
  const h: Harness = {
    dir,
    rt,
    at: (days) => { clock = fixedClock(new Date(Date.parse(start) + days * 86_400_000).toISOString()); },
    call,
    data: async (name, args = {}) => {
      const r = await call(name, args);
      if (!r.ok) throw new Error(`${name}: ${r.error.code} ${r.error.message}`);
      return r.data;
    },
    error: async (name, args = {}) => {
      const r = await call(name, args);
      expect(r.ok, `${name} should fail`).toBe(false);
      return r.error;
    },
  };
  await h.data("chiron_project_init", { name: "P", objective: "o" });
  return h;
}

const dim = (status: string) => ({ status, basis: status === "not_assessed" ? "unknown" : "model_judgment", check_ids: [] });
/** A minimal assessment body; override what the scenario needs. */
export const assessment = (over: Record<string, unknown> = {}) => ({
  evaluator: { kind: "model", name: "test" }, readability: "full",
  dimensions: { correctness: dim("meets"), reasoning: dim("meets"), transfer: dim("not_assessed"), independent_verification: dim("not_assessed") },
  checks: [], outcome: "meets", level_demonstrated: "independent_solution", confidence: "medium", interpretation_uncertain: false,
  misconceptions: [], resolved_misconceptions: [], summary: "s", feedback: "f", limitations: [], verified: ["read"], unverified: [], next_steps: [], ...over,
});
export const failing = (over: Record<string, unknown> = {}) =>
  assessment({ outcome: "does_not_meet", level_demonstrated: undefined, dimensions: { correctness: dim("not_met"), reasoning: dim("not_met"), transfer: dim("not_assessed"), independent_verification: dim("not_assessed") }, next_steps: [{ type: "practice", description: "retry" }], ...over });
