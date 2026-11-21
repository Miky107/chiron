import { z } from "zod";
import { LEGACY_SCHEMAS, SCHEMAS } from "../core/version.js";
import {
  ACTIVITY_KINDS, ASSISTANCE, ERROR_CAUSES, ASSISTANCE_EVIDENCE, CONFIDENCE, LEVELS, NOVELTY, OUTCOMES, ROLES, SCAFFOLDS, TRANSFER_DISTANCE,
  artifactRef, isoTimestamp, recordId, sha256Hex, slug, sourceRef, tag, timeLimitS,
} from "./schema-core.js";

const activityFields = {
    id: recordId,
    project_id: recordId,
    title: z.string().min(1).max(300),
    kind: z.enum(ACTIVITY_KINDS),
    role: z.enum(ROLES).default("practice"),
    scaffold: z.enum(SCAFFOLDS).default("full_problem"),
    transfer_distance: z.enum(TRANSFER_DISTANCE).optional(),
    goal: z.string().min(1).max(2000),
    success_condition: z.string().min(1).max(2000),
    competencies: z.array(slug).default([]),
    challenge_file: z.string().max(512).optional(),
    sources: z.array(sourceRef).default([]),
    relations: z.object({ transfer_of: recordId.optional(), follows: recordId.optional() }).strict().default({}),
    created_at: isoTimestamp,
};
/** v2: an activity names at least one competency unless it is explicitly uncategorized (never a silent "general"). */
export const activitySchema = z
  .object({ schema: z.literal(SCHEMAS.activity), ...activityFields, uncategorized: z.boolean().default(false), goal_id: recordId.optional(), time_limit_s: timeLimitS.optional() })
  .strict()
  .refine((a) => a.competencies.length > 0 || a.uncategorized, { message: "name at least one competency, or set uncategorized: true", path: ["competencies"] });
export type Activity = z.infer<typeof activitySchema>;
export const activityV1Schema = z.object({ schema: z.literal(LEGACY_SCHEMAS.activity), ...activityFields }).strict();
export function activityFromV1(a: z.infer<typeof activityV1Schema>): Activity {
  return { ...a, schema: SCHEMAS.activity, uncategorized: a.competencies.length === 0 };
}

const ATTEMPT_TYPES = ["explanation", "prediction", "solution", "derivation", "code", "critique", "experiment_report", "retrieval"] as const;
const PREDICTED = ["meets", "partially_meets", "does_not_meet"] as const;
const attemptFields = {
  id: recordId,
  project_id: recordId,
  activity_id: recordId,
  type: z.enum(ATTEMPT_TYPES),
  summary: z.string().min(1).max(8000),
  fidelity: z.enum(["verbatim", "summary", "files_only"]),
  artifacts: z.array(artifactRef).default([]),
  started_at: isoTimestamp.optional(),
  submitted_at: isoTimestamp,
  created_at: isoTimestamp,
  client_ref: z.string().max(100).optional(),
  status: z.literal("submitted"),
};
const needsOne = (x: object) => Object.values(x).some((v) => v !== undefined);
/** Confidence as a percentage (0-100), captured before any feedback (calibration; Koriat & Bjork). */
export const confidencePct = z.number().min(0).max(100);
export const attemptSchema = z
  .object({
    schema: z.literal(SCHEMAS.attempt),
    ...attemptFields,
    session_id: recordId.optional(),
    item_id: recordId.optional(),
    assistance: z
      .object({
        level: z.enum(ASSISTANCE),
        evidence: z.enum(ASSISTANCE_EVIDENCE),
        hints: z.number().int().min(0).max(100).optional(),
        notes: z.string().max(1000).optional(),
        /** True when the server raised the declared level from recorded hints. */
        derived_from_hints: z.boolean().default(false),
      })
      .strict(),
    /** Highest hint rung (0-4) given for this work before it was submitted. */
    hint_max_rung: z.number().int().min(0).max(4).default(0),
    /** False for a retry of the same activity on the same study day. */
    first_try: z.boolean().default(true),
    /** Measured seconds spent, the limit that applied (input, item or activity) and whether the work ran past it. */
    elapsed_s: z.number().min(0).max(86_400).optional(),
    time_limit_s: timeLimitS.optional(),
    over_time: z.boolean().optional(),
    /** Why a miss happened, when the work missed. */
    cause: z.enum(ERROR_CAUSES).optional(),
    self_assessment: z
      .object({ confidence_pct: confidencePct.optional(), predicted_outcome: z.enum(PREDICTED).optional(), reflection: z.string().max(2000).optional() })
      .strict()
      .refine(needsOne, "self_assessment needs at least one field")
      .optional(),
  })
  .strict();
export type Attempt = z.infer<typeof attemptSchema>;

/** Legacy three-step confidence, mapped to the midpoint a learner would most likely have meant. */
export const LEGACY_CONFIDENCE_PCT: Record<(typeof CONFIDENCE)[number], number> = { low: 30, medium: 60, high: 90 };
export const attemptV1Schema = z
  .object({
    schema: z.literal(LEGACY_SCHEMAS.attempt),
    ...attemptFields,
    assistance: z.object({ level: z.enum(ASSISTANCE), evidence: z.enum(ASSISTANCE_EVIDENCE), hints: z.number().int().min(0).max(100).optional(), notes: z.string().max(1000).optional() }).strict(),
    self_assessment: z
      .object({ confidence: z.enum(CONFIDENCE).optional(), predicted_outcome: z.enum(PREDICTED).optional(), reflection: z.string().max(2000).optional() })
      .strict()
      .optional(),
  })
  .strict();
export function attemptFromV1(a: z.infer<typeof attemptV1Schema>): Attempt {
  const { self_assessment: sa, ...rest } = a;
  const rung = a.assistance.level === "generated" ? 4 : a.assistance.level === "hint" ? Math.min(Math.max(a.assistance.hints ?? 1, 1), 3) : 0;
  const self = sa
    ? {
        ...(sa.confidence ? { confidence_pct: LEGACY_CONFIDENCE_PCT[sa.confidence] } : {}),
        ...(sa.predicted_outcome ? { predicted_outcome: sa.predicted_outcome } : {}),
        ...(sa.reflection ? { reflection: sa.reflection } : {}),
      }
    : undefined;
  return {
    ...rest,
    schema: SCHEMAS.attempt,
    assistance: { ...a.assistance, derived_from_hints: false },
    hint_max_rung: rung,
    first_try: true,
    ...(self && needsOne(self) ? { self_assessment: self } : {}),
  };
}

const dimension = z
  .object({
    status: z.enum(["meets", "partial", "not_met", "not_assessed"]),
    basis: z.enum(["test_result", "model_judgment", "self_report", "unknown"]),
    note: z.string().max(2000).optional(),
    check_ids: z.array(z.string()).default([]),
  })
  .strict();
export type Dimension = z.infer<typeof dimension>;
export const dimensionsSchema = z.object({ correctness: dimension, reasoning: dimension, transfer: dimension, independent_verification: dimension }).strict();

export const BACKENDS = ["local", "remote", "other"] as const;
export const checkSchema = z
  .object({
    id: z.string().min(1).max(60),
    kind: z.enum(["test_run", "benchmark", "derivation_check", "numeric_check", "literature_check", "proof_check", "manual_review", "other"]),
    description: z.string().min(1).max(1000),
    status: z.enum(["passed", "failed", "inconclusive", "not_run"]),
    executed_by: z.enum(["user", "agent", "tool", "ci", "remote_runner", "nobody"]),
    performed_at: isoTimestamp.optional(),
    command: z.string().max(1000).optional(),
    output_sha256: sha256Hex.optional(),
    reason_not_run: z.string().max(500).optional(),
    environment: z
      .object({
        backend: z.enum(BACKENDS),
        device: z.string().max(200).optional(),
        os: z.string().max(100).optional(),
        toolchain: z.string().max(300).optional(),
        metrics: z.record(z.string(), z.union([z.number(), z.string()])).optional(),
      })
      .strict()
      .optional(),
    authorization: z.object({ by: z.string().min(1).max(200), scope: z.string().min(1).max(500) }).strict().optional(),
  })
  .strict();
export type Check = z.infer<typeof checkSchema>;

export const followUpSchema = z
  .object({ type: z.enum(["review", "transfer", "practice", "read", "investigate", "other"]), description: z.string().min(1).max(1000), due_after_days: z.number().int().min(0).max(3650).optional() })
  .strict();

/** A misconception is keyed by (competency, tag); the competency defaults to the activity's only competency. */
const misconception = z.object({ tag, description: z.string().min(1).max(1000), competency: slug.optional() }).strict();
const resolvedRef = z.string().regex(/^([a-z0-9]+(-[a-z0-9]+)*:)?[a-z0-9][a-z0-9_.-]{1,60}$/, "tag or competency:tag");
/** Fields the evaluator supplies; the store adds identity, artifacts and derived assistance. */
export const assessmentBody = z
  .object({
    evaluator: z.object({ kind: z.enum(["model", "human", "tool", "mixed"]), name: z.string().min(1).max(200), model_id: z.string().max(200).optional() }).strict(),
    readability: z.enum(["full", "partial", "unreadable"]),
    readability_note: z.string().max(1000).optional(),
    dimensions: dimensionsSchema,
    checks: z.array(checkSchema).default([]),
    outcome: z.enum(OUTCOMES),
    /** Why the work missed (failed or partial outcomes): concept, procedure, slip, speed, recall or other. */
    cause: z.enum(ERROR_CAUSES).optional(),
    level_demonstrated: z.enum(LEVELS).optional(),
    confidence: z.enum(CONFIDENCE),
    interpretation_uncertain: z.boolean().default(false),
    misconceptions: z.array(misconception).default([]),
    /**
     * Earlier misconceptions this work shows corrected, as `tag` (scoped to this activity's competencies) or
     * `competency:tag`. Absence of an error is not evidence of its correction.
     */
    resolved_misconceptions: z.array(resolvedRef).default([]),
    /** For multi-competency work that failed: the competencies the failure belongs to. Others are not lapsed. */
    failed_competencies: z.array(slug).optional(),
    /** Why a confident error carries no misconception tag (e.g. a slip). */
    no_misconception_reason: z.string().min(1).max(500).optional(),
    summary: z.string().min(1).max(4000),
    feedback: z.string().min(1).max(8000),
    limitations: z.array(z.string().max(1000)).default([]),
    verified: z.array(z.string().max(500)).default([]),
    unverified: z.array(z.string().max(500)).default([]),
    next_steps: z.array(followUpSchema).default([]),
  })
  .strict();
export type AssessmentBody = z.infer<typeof assessmentBody>;

const assessmentStored = {
    id: recordId,
    project_id: recordId,
    activity_id: recordId,
    attempt_ids: z.array(recordId).min(1),
    supersedes: recordId.optional(),
    assessed_at: isoTimestamp,
    assistance: z.enum(ASSISTANCE),
    artifacts: z.array(artifactRef).default([]),
    /** Paths whose content differed from what the attempt recorded when this assessment ran. */
    changed_since_attempt: z.array(z.string()).default([]),
    tool_version: z.string(),
};
export const assessmentSchema = assessmentBody.extend({ schema: z.literal(SCHEMAS.assessment), ...assessmentStored }).strict();
export type Assessment = z.infer<typeof assessmentSchema>;
export const assessmentV1Schema = assessmentBody
  .omit({ failed_competencies: true, no_misconception_reason: true, cause: true })
  .extend({ schema: z.literal(LEGACY_SCHEMAS.assessment), ...assessmentStored })
  .strict();
export const assessmentFromV1 = (a: z.infer<typeof assessmentV1Schema>): Assessment => ({ ...a, schema: SCHEMAS.assessment });

const reviewFields = {
  id: recordId,
  project_id: recordId,
  competency: slug,
  activity_id: recordId.optional(),
  performed_at: isoTimestamp,
  outcome: z.enum(["recalled", "partial", "forgot"]),
  assistance: z.enum(ASSISTANCE),
  transfer_probe: z.boolean().default(false),
  notes: z.string().max(2000).optional(),
  artifacts: z.array(artifactRef).default([]),
  created_at: isoTimestamp,
};
export const reviewSchema = z
  .object({
    schema: z.literal(SCHEMAS.review),
    ...reviewFields,
    session_id: recordId.optional(),
    item_id: recordId.optional(),
    /** The learner's confidence before the answer was revealed. */
    confidence_pct: confidencePct.optional(),
    /** Highest hint rung used before answering (0 = unaided). */
    hint_rung: z.number().int().min(0).max(4).default(0),
    latency_s: z.number().min(0).max(86_400).optional(),
    time_limit_s: timeLimitS.optional(),
    /** The answer took longer than the limit: a correct answer is then graded at most Hard. */
    over_time: z.boolean().optional(),
    /** Why a miss happened (partial or forgot). */
    cause: z.enum(ERROR_CAUSES).optional(),
    /** For method-identification prompts: the competency the learner chose. */
    method_chosen: slug.optional(),
    /** The learner accepted an Easy grade (only offered for confident, fast, unaided recall). */
    easy_accepted: z.boolean().default(false),
    misconception_tag: tag.optional(),
    no_misconception_reason: z.string().min(1).max(500).optional(),
    /** A planned self-explanation (§6): the answer to "why does this hold, and when would it fail?" against the key ideas. */
    elaboration: z.enum(["met", "missed"]).optional(),
  })
  .strict();
export type Review = z.infer<typeof reviewSchema>;
export const reviewV1Schema = z.object({ schema: z.literal(LEGACY_SCHEMAS.review), ...reviewFields, confidence: z.enum(CONFIDENCE).optional() }).strict();
export function reviewFromV1(r: z.infer<typeof reviewV1Schema>): Review {
  const { confidence, ...rest } = r;
  const hint_rung = r.assistance === "generated" ? 4 : r.assistance === "hint" ? 1 : 0;
  return { ...rest, schema: SCHEMAS.review, hint_rung, easy_accepted: false, ...(confidence ? { confidence_pct: LEGACY_CONFIDENCE_PCT[confidence] } : {}) };
}

export const literatureCheckSchema = z
  .object({ source: sourceRef, relation: z.enum(["matches", "related", "contradicts", "not_found"]), access: z.enum(["read", "abstract_only", "not_accessed"]), checked_at: isoTimestamp, note: z.string().max(1000).optional() })
  .strict();
export const rediscoveryBody = z
  .object({
    title: z.string().min(1).max(300),
    statement: z.string().min(1).max(8000),
    competencies: z.array(slug).default([]),
    activity_id: recordId.optional(),
    literature_checks: z.array(literatureCheckSchema).default([]),
    reconstructed_at: isoTimestamp,
    literature_consulted_after_reconstruction: z.enum(["yes", "no", "unknown"]),
    novelty: z.enum(NOVELTY),
    novelty_rationale: z.string().min(1).max(2000),
    review: z.object({ by: z.string().min(1).max(300), reference: z.string().min(1).max(1000) }).strict().optional(),
    caveats: z.array(z.string().max(1000)).default([]),
  })
  .strict();
export type RediscoveryBody = z.infer<typeof rediscoveryBody>;
export const rediscoverySchema = rediscoveryBody
  .extend({ schema: z.literal(SCHEMAS.rediscovery), id: recordId, project_id: recordId, created_at: isoTimestamp, artifacts: z.array(artifactRef).default([]), tool_version: z.string() })
  .strict();
export type Rediscovery = z.infer<typeof rediscoverySchema>;
