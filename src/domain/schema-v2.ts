import { z } from "zod";
import { SCHEMAS } from "../core/version.js";
import { SCAFFOLDS, WEEKDAYS, externalRef, isoDate, isoTimestamp, recordId, slug, sourceRef, standardSchema, timeLimitS } from "./schema-core.js";

const base = { id: recordId, project_id: recordId };

/** A learning goal: what to learn by when, and how much time the learner has. */
export const goalSchema = z
  .object({
    schema: z.literal(SCHEMAS.goal),
    ...base,
    title: z.string().min(1).max(300),
    competencies: z.array(slug).min(1),
    target_date: isoDate.optional(),
    /** Retention the scheduler aims for; higher means more reviews. */
    desired_retention: z.number().min(0.8).max(0.95).default(0.9),
    weekly_budget_min: z.number().int().min(10).max(5000).optional(),
    daily_budget_min: z.number().int().min(5).max(600).default(20),
    study_days: z.array(z.enum(WEEKDAYS)).min(1).optional(),
    /** Implementation intention (Gollwitzer): when and where the learner will study. */
    intention: z.object({ when: z.string().min(1).max(200), where: z.string().max(200).optional() }).strict().optional(),
    status: z.enum(["active", "paused", "done", "abandoned"]).default("active"),
    /** A learner-supplied external benchmark for the whole goal. */
    standard: standardSchema.optional(),
    supersedes: recordId.optional(),
    created_at: isoTimestamp,
  })
  .strict();
export type Goal = z.infer<typeof goalSchema>;

export const sessionSchema = z
  .object({
    schema: z.literal(SCHEMAS.session),
    ...base,
    goal_id: recordId.optional(),
    host: z.string().max(100).optional(),
    started_at: isoTimestamp,
    planned_min: z.number().int().min(1).max(600).optional(),
    plan_digest: z.string().max(200).optional(),
  })
  .strict();
export type Session = z.infer<typeof sessionSchema>;

/** A session end is its own immutable record (suffix file), so the start record is never rewritten. */
export const sessionEndSchema = z
  .object({
    schema: z.literal(SCHEMAS.session_end),
    ...base,
    session_id: recordId,
    ended_at: isoTimestamp,
    minutes: z.number().min(0).max(1440),
    end_reason: z.enum(["done", "budget", "learner_stopped", "interrupted", "inferred"]),
    next_intention: z.string().max(500).optional(),
    closing_recall: z.string().max(4000).optional(),
    /** Share of the session the learner spent producing (vs reading or listening), 0-1. */
    learner_share: z.number().min(0).max(1).optional(),
    note: z.string().max(2000).optional(),
  })
  .strict();
export type SessionEnd = z.infer<typeof sessionEndSchema>;

export const ITEM_KINDS = [
  "recall", "short_answer", "explain_why", "prequestion", "compare_cases", "method_id", "predict_output", "trace", "parsons", "fill_gap",
  "modify", "write_to_tests", "kata", "debug", "definition", "statement", "key_idea", "proof_reconstruction", "proof_validation",
  "compare_methods", "problem", "teach_back",
] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];

/** Default minutes per item kind, used when an item has no est_minutes. */
export const ITEM_MINUTES: Record<ItemKind, number> = {
  recall: 1.5, definition: 1.5, statement: 1.5, short_answer: 3, method_id: 3, prequestion: 3, predict_output: 4, trace: 4, parsons: 6,
  explain_why: 5, key_idea: 5, fill_gap: 10, modify: 10, kata: 15, write_to_tests: 15, debug: 12, problem: 12, proof_reconstruction: 15,
  proof_validation: 12, compare_cases: 15, compare_methods: 15, teach_back: 6,
};

export const itemCheckSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("exact"), answer: z.string().min(1).max(2000), normalize: z.enum(["none", "trim", "casefold", "whitespace"]).default("trim") }).strict(),
  z.object({ mode: z.literal("numeric"), answer: z.number(), tolerance: z.number().min(0).default(0), unit: z.string().min(1).max(40).optional() }).strict(),
  z.object({ mode: z.literal("choice"), options: z.array(z.string().min(1).max(500)).min(2).max(12), correct: z.array(z.number().int().min(0)).min(1) }).strict(),
  z.object({ mode: z.literal("order"), lines: z.array(z.string().max(500)).min(2).max(60), distractors: z.array(z.string().max(500)).default([]) }).strict(),
  z.object({ mode: z.literal("tests"), lab_id: recordId }).strict(),
  z.object({ mode: z.literal("rubric"), key_ideas: z.array(z.string().min(1).max(500)).min(1).max(20), reference: z.string().max(4000).optional() }).strict(),
]);
export type ItemCheck = z.infer<typeof itemCheckSchema>;

export const itemSchema = z
  .object({
    schema: z.literal(SCHEMAS.item),
    ...base,
    competency: slug,
    kind: z.enum(ITEM_KINDS),
    prompt: z.string().min(1).max(8000),
    prompt_file: z.string().max(512).optional(),
    /** Variants of the same question share a family; a different family counts as unseen for mastery. */
    family: z.string().min(1).max(80).optional(),
    surface: z.array(z.string().min(1).max(60)).max(10).default([]),
    transfer_distance: z.enum(["same", "near", "far"]).default("same"),
    scaffold: z.enum(SCAFFOLDS).default("full_problem"),
    check: itemCheckSchema.optional(),
    /** `competency`: reviewing it updates the competency's memory; `own`: it has its own schedule. */
    schedule: z.enum(["competency", "own"]).default("competency"),
    est_minutes: z.number().min(0.5).max(120).optional(),
    /** Seconds allowed: a timed item. A correct answer past it is graded at most Hard (domain/timing.ts). */
    time_limit_s: timeLimitS.optional(),
    author: z.enum(["learner", "agent", "imported"]),
    /** Agent-authored items are unvetted until checked; only vetted items can support a mastery claim. */
    vetted: z.boolean().default(false),
    sources: z.array(sourceRef).default([]),
    external_refs: z.array(externalRef).default([]),
    supersedes: recordId.optional(),
    retired: z.boolean().default(false),
    created_at: isoTimestamp,
  })
  .strict()
  .refine((i) => { const c = i.check; return c?.mode !== "choice" || c.correct.every((k) => k < c.options.length); }, { message: "choice.correct indexes an option that does not exist", path: ["check"] });
export type Item = z.infer<typeof itemSchema>;

/** A hint the server saw being given. Its rung bounds the assistance label of the next attempt or review. */
export const hintSchema = z
  .object({
    schema: z.literal(SCHEMAS.hint),
    ...base,
    session_id: recordId.optional(),
    activity_id: recordId.optional(),
    item_id: recordId.optional(),
    competency: slug.optional(),
    /** 0 restate goal · 1 point to the relevant idea · 2 strategy · 3 partial step · 4 bottom-out (the answer). */
    rung: z.number().int().min(0).max(4),
    requested_by: z.enum(["learner", "agent"]),
    after_attempt: z.boolean().default(false),
    summary: z.string().min(1).max(1000),
    given_at: isoTimestamp,
  })
  .strict()
  .refine((h) => h.activity_id || h.item_id || h.competency, { message: "a hint needs an activity_id, item_id or competency", path: ["activity_id"] });
export type Hint = z.infer<typeof hintSchema>;

export const activityCloseSchema = z
  .object({
    schema: z.literal(SCHEMAS.activity_close),
    ...base,
    activity_id: recordId,
    status: z.enum(["completed", "abandoned", "superseded"]),
    reason: z.string().min(1).max(1000),
    replaced_by: recordId.optional(),
    closed_at: isoTimestamp,
  })
  .strict();
export type ActivityClose = z.infer<typeof activityCloseSchema>;

export const SUPERSEDE_REASONS = ["entered_in_error", "wrong_assistance_label", "wrong_files", "duplicate"] as const;
export const attemptSupersedeSchema = z
  .object({
    schema: z.literal(SCHEMAS.attempt_supersede),
    ...base,
    attempt_id: recordId,
    reason: z.enum(SUPERSEDE_REASONS),
    replacement_id: recordId.optional(),
    note: z.string().max(1000).optional(),
    created_at: isoTimestamp,
  })
  .strict();
export type AttemptSupersede = z.infer<typeof attemptSupersedeSchema>;
