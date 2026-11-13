import type { band, MemoryState, StudyData, Trial } from "./memory.js";
import type { CompetencyProgress } from "./progress.js";
import type { Competency, Goal, Item } from "./schema.js";

/** Candidate rules in priority order (§7.2). */
export const RULES = ["requeue", "hypercorrect", "due_review", "reteach", "open_activity", "drill", "prerequisite", "ladder", "new", "prequestion", "free_recall"] as const;
export type Rule = (typeof RULES)[number];
export type Horizon = "next" | "today" | "week";
export type DeferReason = "budget" | "band" | "backlog" | "blocked" | "stale";

/** `part: 1` marks the first half of a split new unit (§7.3): the prequestion and a worked example, the rest next study day. */
export interface Entry { rule: Rule; target: string; item_id?: string; activity_id?: string; prompt_preview?: string; est_min: number; reason: string; evidence: string[]; method_id_step?: boolean; part?: 1; elaborate?: true }
/** reason says why it waits; step is what to do when it is taken up. */
export interface Deferred { rule: Rule; target: string; activity_id?: string; deferred_reason: DeferReason; reason: string; step?: string }
export interface Block { kind: string; entries: Entry[]; mode?: "interleaved" | "blocked"; note?: string }
export interface Day { date: string; study_day: boolean; est_min: number; reviews: number; new: string[]; reason: string; note?: string }
/** Goal competencies the forecast does not introduce before the target date (§7.3), and the budget that would. */
export interface Coverage {
  target_date: string; budget_min: number; at_risk: { competency: string; reason: string }[];
  extra_min_per_day: number | null; note: string;
}
export interface Plan {
  now: string; horizon: Horizon; budget_min: number; est_min: number; blocks: Block[]; deferred: Deferred[]; days?: Day[];
  band: ReturnType<typeof band>; notes: string[]; coverage?: Coverage;
}
export interface PlanOpts { now: Date; horizon: Horizon; goal_id?: string | undefined; budget_min?: number | undefined; session_id?: string | undefined }
/** Views already derived from the same data at the same `now` (a memo, §15.2). The plan is identical with or without them. */
export interface Precomputed { trials: Trial[]; states: Map<string, MemoryState>; progress: CompetencyProgress[] }

export const WEIGHT: Record<Competency["importance"], number> = { core: 1, supporting: 0.7, optional: 0.4 };
export const OPENING_MIN = 2;
export const CLOSING_MIN = 3;
export const NEW_MIN = 12;
/** The first half of a split new unit: a worked example after the opening prequestion. */
export const PART1_MIN = 6;
/** Minutes per review, shared with resume so both quote the same estimate. */
export const REVIEW_MIN = 2;
export const round1 = (x: number) => Math.round(x * 10) / 10;

export interface Ctx {
  d: StudyData; now: Date; today: string; states: Map<string, MemoryState>; trials: Trial[]; prog: Map<string, CompetencyProgress>;
  goals: Goal[]; scope: Set<string>; items: Item[]; comps: Record<string, Competency>; target?: number | undefined;
}

export const dependents = (comps: Record<string, Competency>, c: string) => Object.values(comps).filter((x) => x.prerequisites.includes(c)).length;
/** Goal-scope units with any practice: each needs one retrieval in the two days before a target date (§7.3, §20.2). */
export const startedUnits = (c: Ctx): number => [...c.scope].filter((x) => (c.states.get(x)?.status ?? "not_started") !== "not_started").length;
/** Reviews the two days before a target date hold: 2 × (budget − bookends) / REVIEW_MIN. */
export const examWindowCap = (budget: number): number => 2 * Math.floor((budget - OPENING_MIN - CLOSING_MIN) / REVIEW_MIN);
export const coverageNote = (started: number, budget: number, cap: number): string =>
  `${started} units are started; at ${budget} min/day the two days before the target date can retrieve about ${cap}, so new material waits until after the target date (or raise the budget)`;
