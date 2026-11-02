import { z } from "zod";
import { SCHEMAS } from "../core/version.js";

export const isoTimestamp = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/, "ISO 8601 timestamp with timezone")
  .refine((s) => {
    // Date.parse silently rolls impossible dates (2026-02-30 -> Mar 2); require the calendar date to round-trip.
    const [y, m, d] = s.slice(0, 10).split("-").map(Number) as [number, number, number];
    const u = new Date(Date.UTC(y, m - 1, d));
    return !Number.isNaN(Date.parse(s)) && u.getUTCFullYear() === y && u.getUTCMonth() === m - 1 && u.getUTCDate() === d && +s.slice(11, 13) < 24;
  }, "not a valid date");
export const recordId = z.string().regex(/^[a-z]{2,6}_[0-9a-z]{8,40}$/, "Chiron record id");
export const slug = z.string().min(1).max(80).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "lowercase words separated by single dashes");
export const sha256Hex = z.string().regex(/^[a-f0-9]{64}$/);
export const commit40 = z.string().regex(/^[a-f0-9]{40}$/, "full 40-hex git commit id");

export const ACTIVITY_KINDS = ["math", "programming", "writing", "reading", "experiment", "discussion", "other"] as const;
export const ROLES = ["diagnostic", "practice", "transfer", "review", "investigation"] as const;
export const ASSISTANCE = ["none", "hint", "pair_programming", "generated", "unknown"] as const;
export const ASSISTANCE_EVIDENCE = ["user_reported", "observed", "unknown"] as const;
export const LEVELS = ["exposure", "explanation", "guided_application", "independent_solution", "transfer", "research_inquiry"] as const;
export const OUTCOMES = ["meets", "partially_meets", "does_not_meet", "inconclusive"] as const;
export const NOVELTY = ["unchecked", "known_prior_art", "under_investigation", "externally_reviewed"] as const;
/** How much of the solution the task itself gives away (worked-example fading: Renkl & Atkinson 2003). */
export const SCAFFOLDS = ["worked_example", "completion", "full_problem"] as const;
export const TRANSFER_DISTANCE = ["near", "far"] as const;
export const CONFIDENCE = ["low", "medium", "high"] as const;
export type Scaffold = (typeof SCAFFOLDS)[number];
export type Assistance = (typeof ASSISTANCE)[number];
export type Level = (typeof LEVELS)[number];
export type Role = (typeof ROLES)[number];

export const sourceRef = z
  .object({ title: z.string().min(1).max(300), url: z.string().max(500).optional(), doi: z.string().max(200).optional(), citation: z.string().max(1000).optional() })
  .strict();
export type SourceRef = z.infer<typeof sourceRef>;

/** A pointer to the learner's own file, pinned by hash. Chiron does not copy it unless asked to preserve it. */
export const artifactRef = z
  .object({
    path: z.string().min(1).max(1024),
    external: z.boolean().default(false),
    sha256: sha256Hex,
    bytes: z.number().int().nonnegative(),
    mime_type: z.string().optional(),
    observed_at: isoTimestamp,
    git_commit: commit40.optional(),
    /** Present only when the bytes were preserved under .chiron/snapshots/ (opt-in). */
    snapshot: sha256Hex.optional(),
    warnings: z.array(z.string()).default([]),
  })
  .strict();
export type ArtifactRef = z.infer<typeof artifactRef>;

export const projectSchema = z
  .object({ schema: z.literal(SCHEMAS.project), id: recordId, name: z.string().min(1).max(200), objective: z.string().min(1).max(2000), created_at: isoTimestamp })
  .strict();
export type ProjectMeta = z.infer<typeof projectSchema>;

export const competencySchema = z.object({ name: z.string().min(1).max(200), description: z.string().max(2000).optional(), prerequisites: z.array(slug).default([]) }).strict();
export const competenciesFileSchema = z.object({ schema: z.literal(SCHEMAS.competencies), competencies: z.record(slug, competencySchema).default({}) }).strict();
export type Competency = z.infer<typeof competencySchema>;

export const activitySchema = z
  .object({
    schema: z.literal(SCHEMAS.activity),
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
  })
  .strict();
export type Activity = z.infer<typeof activitySchema>;

export const attemptSchema = z
  .object({
    schema: z.literal(SCHEMAS.attempt),
    id: recordId,
    project_id: recordId,
    activity_id: recordId,
    type: z.enum(["explanation", "prediction", "solution", "derivation", "code", "critique", "experiment_report", "retrieval"]),
    summary: z.string().min(1).max(8000),
    fidelity: z.enum(["verbatim", "summary", "files_only"]),
    assistance: z
      .object({ level: z.enum(ASSISTANCE), evidence: z.enum(ASSISTANCE_EVIDENCE), hints: z.number().int().min(0).max(100).optional(), notes: z.string().max(1000).optional() })
      .strict(),
    /** The learner's own judgment, captured before any feedback (calibration; Koriat & Bjork). */
    self_assessment: z
      .object({ confidence: z.enum(CONFIDENCE).optional(), predicted_outcome: z.enum(["meets", "partially_meets", "does_not_meet"]).optional(), reflection: z.string().max(2000).optional() })
      .strict()
      .refine((x) => x.confidence || x.predicted_outcome || x.reflection, "self_assessment needs at least one field")
      .optional(),
    artifacts: z.array(artifactRef).default([]),
    started_at: isoTimestamp.optional(),
    submitted_at: isoTimestamp,
    created_at: isoTimestamp,
    client_ref: z.string().max(100).optional(),
    status: z.literal("submitted"),
  })
  .strict();
export type Attempt = z.infer<typeof attemptSchema>;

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

/** Fields the evaluator supplies; the store adds identity, artifacts and derived assistance. */
export const assessmentBody = z
  .object({
    evaluator: z.object({ kind: z.enum(["model", "human", "tool", "mixed"]), name: z.string().min(1).max(200), model_id: z.string().max(200).optional() }).strict(),
    readability: z.enum(["full", "partial", "unreadable"]),
    readability_note: z.string().max(1000).optional(),
    dimensions: dimensionsSchema,
    checks: z.array(checkSchema).default([]),
    outcome: z.enum(OUTCOMES),
    level_demonstrated: z.enum(LEVELS).optional(),
    confidence: z.enum(CONFIDENCE),
    interpretation_uncertain: z.boolean().default(false),
    misconceptions: z.array(z.object({ tag: z.string().regex(/^[a-z0-9][a-z0-9_.-]{1,60}$/), description: z.string().min(1).max(1000) }).strict()).default([]),
    /** Tags of earlier misconceptions this work shows corrected. Absence of an error is not evidence of its correction. */
    resolved_misconceptions: z.array(z.string().regex(/^[a-z0-9][a-z0-9_.-]{1,60}$/)).default([]),
    summary: z.string().min(1).max(4000),
    feedback: z.string().min(1).max(8000),
    limitations: z.array(z.string().max(1000)).default([]),
    verified: z.array(z.string().max(500)).default([]),
    unverified: z.array(z.string().max(500)).default([]),
    next_steps: z.array(followUpSchema).default([]),
  })
  .strict();
export type AssessmentBody = z.infer<typeof assessmentBody>;

export const assessmentSchema = assessmentBody
  .extend({
    schema: z.literal(SCHEMAS.assessment),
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
  })
  .strict();
export type Assessment = z.infer<typeof assessmentSchema>;

export const reviewSchema = z
  .object({
    schema: z.literal(SCHEMAS.review),
    id: recordId,
    project_id: recordId,
    competency: slug,
    activity_id: recordId.optional(),
    performed_at: isoTimestamp,
    outcome: z.enum(["recalled", "partial", "forgot"]),
    assistance: z.enum(ASSISTANCE),
    /** The learner's confidence before the answer was revealed. */
    confidence: z.enum(CONFIDENCE).optional(),
    transfer_probe: z.boolean().default(false),
    notes: z.string().max(2000).optional(),
    artifacts: z.array(artifactRef).default([]),
    created_at: isoTimestamp,
  })
  .strict();
export type Review = z.infer<typeof reviewSchema>;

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

export const registrySchema = z
  .object({ schema: z.literal(SCHEMAS.registry), projects: z.array(z.object({ id: recordId, alias: slug, root: z.string().min(1) }).strict()).default([]) })
  .strict();
export type Registry = z.infer<typeof registrySchema>;
