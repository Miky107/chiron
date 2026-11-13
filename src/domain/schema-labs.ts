import { z } from "zod";
import { SCHEMAS } from "../core/version.js";
import { artifactRef, isoTimestamp, recordId, runnerPrefix, slug } from "./schema-core.js";

const base = { id: recordId, project_id: recordId };

/**
 * Code-practice formats, from most to least supported (docs/LEARNING_SCIENCE.md §17): reading and tracing
 * code before writing it, Parsons ordering, completion and modification, then full problems and debugging.
 * `primm` is Predict-Run-Investigate-Modify-Make as a chain of five linked activities.
 */
export const LAB_FORMATS = ["predict_output", "trace", "parsons", "fill_gap", "modify", "write_to_tests", "kata", "debug", "primm"] as const;
export type LabFormat = (typeof LAB_FORMATS)[number];
export const LAB_VISIBILITY = ["learner", "hidden", "reference"] as const;

export const toolchainSchema = z
  .object({
    name: z.string().min(1).max(40),
    language: z.string().min(1).max(40),
    /** What decided it: `language` (given explicitly), `marker:<file>` or `path:<executable>`. */
    detected_by: z.string().min(1).max(200),
  })
  .strict();
export type Toolchain = z.infer<typeof toolchainSchema>;

/**
 * A code lab: a folder of learner files plus hidden tests and a reference solution that live only in
 * Chiron's own state (`.chiron/labs/<id>/`), never next to the learner's files. Chiron never runs the
 * commands; the agent or the learner does, and records the real result as a check.
 */
export const labSchema = z
  .object({
    schema: z.literal(SCHEMAS.lab),
    ...base,
    competency: slug,
    item_id: recordId.optional(),
    format: z.enum(LAB_FORMATS),
    title: z.string().min(1).max(200),
    /** Project-relative folder holding the learner files. */
    dir: z.string().min(1).max(512),
    toolchain: toolchainSchema,
    /** Run from `dir`. */
    test_command: z.string().min(1).max(500),
    /** Run from `dir`; points at the hidden tests under `.chiron/labs/<id>/hidden`. */
    hidden_test_command: z.string().min(1).max(1000).optional(),
    /** Already part of both commands; kept to say where the toolchain comes from. */
    runner_prefix: runnerPrefix.optional(),
    /** The toolchain was missing when the lab was made: the files exist, and the tests have not run. */
    not_run: z.object({ reason: z.string().min(1).max(500), install: z.string().min(1).max(300), available: z.array(z.string().max(40)).max(20) }).strict().optional(),
    learner_files: z.array(z.string().min(1).max(512)).max(50).default([]),
    hidden_files: z.array(z.string().min(1).max(512)).max(50).default([]),
    reference_files: z.array(z.string().min(1).max(512)).max(50).default([]),
    /** PRIMM: the five linked activities, in order. */
    activities: z.array(recordId).max(5).default([]),
    created_at: isoTimestamp,
  })
  .strict();
export type Lab = z.infer<typeof labSchema>;

export const EVIDENCE_KINDS = ["pdf", "image", "notebook", "text", "audio", "other"] as const;
export const transcriptionSchema = z
  .object({
    text: z.string().min(1).max(20000),
    by: z.enum(["agent", "learner", "tool"]),
    /** verbatim: every mark transcribed; partial: some regions skipped; summary: a paraphrase. */
    fidelity: z.enum(["verbatim", "partial", "summary"]),
    unreadable_regions: z.array(z.string().min(1).max(300)).max(50).default([]),
  })
  .strict();

/** Learner work that is not a plain text file (a PDF of handwritten notes, a photo, a notebook), pinned by hash. */
export const evidenceSchema = z
  .object({
    schema: z.literal(SCHEMAS.evidence),
    ...base,
    kind: z.enum(EVIDENCE_KINDS),
    artifact: artifactRef,
    attempt_id: recordId.optional(),
    activity_id: recordId.optional(),
    pages: z.number().int().min(0).optional(),
    transcription: transcriptionSchema.optional(),
    note: z.string().max(2000).optional(),
    created_at: isoTimestamp,
  })
  .strict();
export type Evidence = z.infer<typeof evidenceSchema>;
