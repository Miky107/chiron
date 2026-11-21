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
/** A calendar day in the learner's own calendar (no time, no zone). */
export const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "calendar date YYYY-MM-DD")
  .refine((s) => {
    const [y, m, d] = s.split("-").map(Number) as [number, number, number];
    const u = new Date(Date.UTC(y, m - 1, d));
    return u.getUTCFullYear() === y && u.getUTCMonth() === m - 1 && u.getUTCDate() === d;
  }, "not a valid date");
export const recordId = z.string().regex(/^[a-z]{2,6}_[0-9a-z]{8,40}$/, "Chiron record id");
export const slug = z.string().min(1).max(80).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "lowercase words separated by single dashes");
export const sha256Hex = z.string().regex(/^[a-f0-9]{64}$/);
export const commit40 = z.string().regex(/^[a-f0-9]{40}$/, "full 40-hex git commit id");
export const tag = z.string().regex(/^[a-z0-9][a-z0-9_.-]{1,60}$/, "misconception tag: lowercase letters, digits, _ . -");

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
/** Interactive > constructive > active > passive (Chi & Wylie 2014). */
export const ICAP = ["passive", "active", "constructive", "interactive"] as const;
/** Verbal confidence a learner can give instead of a number, with the percentage each stands for. */
export const CONFIDENCE_WORDS = { guessing: 10, unsure: 30, maybe: 50, "fairly sure": 75, certain: 95, low: 30, medium: 60, high: 90 } as const;
const CONFIDENCE_HELP = `expected a number 0-100 (the learner's own number, as given) or one of: ${Object.keys(CONFIDENCE_WORDS).join(", ")}`;
/**
 * Tool input: a percentage 0-100 or one of CONFIDENCE_WORDS; always stored as a percentage. Hosts often send a number as a
 * string ("90", "90%"); it is read as that number, so the learner's own value is never swapped for a word.
 */
export const confidenceInput = z
  .preprocess(
    (c) => (typeof c === "string" && /^\s*\d+(\.\d+)?\s*%?\s*$/.test(c) ? Number(c.replace("%", "")) : typeof c === "string" ? c.trim().toLowerCase() : c),
    z.union([z.number().min(0).max(100), z.enum(Object.keys(CONFIDENCE_WORDS) as [keyof typeof CONFIDENCE_WORDS, ...(keyof typeof CONFIDENCE_WORDS)[]])], { errorMap: () => ({ message: CONFIDENCE_HELP }) }),
  )
  .transform((c) => (typeof c === "number" ? c : CONFIDENCE_WORDS[c]));
/** Why a miss happened (error log): the repair differs per cause. */
export const ERROR_CAUSES = ["concept", "procedure", "slip", "speed", "recall", "other"] as const;
export type ErrorCause = (typeof ERROR_CAUSES)[number];
/** A learner-supplied external benchmark for a competency or goal. Free text; Chiron ships none and never interprets it. */
export const standardSchema = z.object({ benchmark: z.string().min(1).max(500), url: z.string().max(500).optional() }).strict();
export type Standard = z.infer<typeof standardSchema>;
/** Seconds allowed for one item or activity (a timed drill); answers over it are graded one step lower. */
export const timeLimitS = z.number().int().min(5).max(86_400);
export const IMPORTANCE = ["core", "supporting", "optional"] as const;
export const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type Scaffold = (typeof SCAFFOLDS)[number];
export type Assistance = (typeof ASSISTANCE)[number];
export type Level = (typeof LEVELS)[number];
export type Role = (typeof ROLES)[number];
export type Importance = (typeof IMPORTANCE)[number];
export type Weekday = (typeof WEEKDAYS)[number];

export const sourceRef = z
  .object({ title: z.string().min(1).max(300), url: z.string().max(500).optional(), doi: z.string().max(200).optional(), citation: z.string().max(1000).optional() })
  .strict();
export type SourceRef = z.infer<typeof sourceRef>;

/** A link to a record in some other system. Opaque to Chiron: it is stored and echoed, never interpreted. */
export const externalRef = z.object({ system: z.string().min(1).max(60), id: z.string().min(1).max(200), url: z.string().max(500).optional() }).strict();
export type ExternalRef = z.infer<typeof externalRef>;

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

export const runnerPrefix = z.string().min(1).max(200).regex(/^[^\r\n\0]+$/, "one line, no control characters");

export const settingsSchema = z
  .object({
    /** IANA zone for the learner's day boundaries; default UTC, so plans never depend on the host. */
    timezone: z.string().min(1).max(60).optional(),
    /** A review at 01:00 belongs to the previous study day when the day starts at 04:00. */
    day_starts_at: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).default("04:00"),
    snapshot_max_file_mb: z.number().positive().max(10_000).default(20),
    snapshot_max_total_mb: z.number().positive().max(100_000).default(200),
    stale_activity_days: z.number().int().min(1).max(365).default(14),
    /** Put in front of every lab test command, e.g. `nix shell nixpkgs#cargo -c`, when the toolchain is not on PATH. */
    runner_prefix: runnerPrefix.optional(),
    /** Adaptive difficulty (see domain/difficulty.ts). All optional; the defaults live in code: start 2, rise after 2, fall after 3. */
    difficulty_start: z.number().int().min(0).max(4).optional(),
    difficulty_rise_after: z.number().int().min(1).max(10).optional(),
    difficulty_fall_after: z.number().int().min(1).max(10).optional(),
  })
  .strict();
export type Settings = z.infer<typeof settingsSchema>;

export const projectSchema = z
  .object({
    schema: z.literal(SCHEMAS.project),
    id: recordId,
    name: z.string().min(1).max(200),
    objective: z.string().min(1).max(2000),
    created_at: isoTimestamp,
    settings: settingsSchema.optional(),
  })
  .strict();
export type ProjectMeta = z.infer<typeof projectSchema>;

export const competencySchema = z
  .object({
    name: z.string().min(1).max(200),
    description: z.string().max(2000).optional(),
    prerequisites: z.array(slug).default([]),
    importance: z.enum(IMPORTANCE).default("supporting"),
    /** Interleaving partners: competencies a learner might confuse with this one. */
    confusable_with: z.array(slug).default([]),
    external_refs: z.array(externalRef).default([]),
    /** A learner-supplied external benchmark this competency is measured against. */
    standard: standardSchema.optional(),
  })
  .strict();
export const competenciesFileSchema = z.object({ schema: z.literal(SCHEMAS.competencies), competencies: z.record(slug, competencySchema).default({}) }).strict();
export type Competency = z.infer<typeof competencySchema>;

export const registrySchema = z
  .object({
    schema: z.literal(SCHEMAS.registry),
    projects: z.array(z.object({ id: recordId, alias: slug, root: z.string().min(1) }).strict()).default([]),
    /** Alias of the project used when a call names none. */
    default: slug.optional(),
  })
  .strict();
export type Registry = z.infer<typeof registrySchema>;
