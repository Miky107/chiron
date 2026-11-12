import { z } from "zod";
import { iso } from "../core/clock.js";
import { ChironError } from "../core/errors.js";
import { ACTIVITY_KINDS, ROLES, ASSISTANCE, ASSISTANCE_EVIDENCE, SCAFFOLDS, confidenceInput, TRANSFER_DISTANCE, assessmentBody, isoTimestamp, recordId, rediscoveryBody, slug, sourceRef } from "../domain/schema.js";
import type { ArtifactSpec } from "../storage/artifacts.js";
import { initProject, registerProject, resolveProject, unregisterProject, type Runtime } from "../storage/project.js";
import * as store from "../storage/store.js";

/** A check that ran but gave no time is taken to have run when it is recorded. */
function withCheckTimes<T extends { checks: { status: string; performed_at?: string }[] }>(body: T, now: string): T {
  return { ...body, checks: body.checks.map((c) => (c.status === "not_run" || c.performed_at ? c : { ...c, performed_at: now })) };
}

export interface Annotations { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean }
export interface InvokeOpts { discover: boolean }
export interface Tool {
  name: string;
  title: string;
  description: string;
  shape: z.ZodRawShape;
  annotations: Annotations;
  run(rt: Runtime, args: any, opts: InvokeOpts): Promise<unknown>;
}

const selector = {
  project_root: z.string().min(1).optional().describe("Absolute path of the Chiron project directory (contains .chiron/)."),
  project: z.string().min(1).optional().describe("Registered project id or alias (see chiron_project_register)."),
};
const artifactSpec = z.object({
  path: z.string().min(1).describe("File path, relative to the project root or absolute. The file is hashed in place, never moved."),
  allow_external: z.boolean().optional().describe("Permit a path outside the project root. Only with the user's explicit permission."),
  preserve: z.boolean().optional().describe("Also keep a read-only content-addressed copy under .chiron/snapshots (opt-in)."),
  git_commit: z.string().optional(),
  mime_type: z.string().optional(),
  accept_unverified: z.boolean().optional().describe("Record a file whose type could not be verified (e.g. a PDF that fails validation)."),
  allow_large: z.boolean().optional(),
}).strict();
const artifacts = z.array(artifactSpec).max(20).default([]);

const read: Annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const append: Annotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const idem: Annotations = { ...append, idempotentHint: true };

async function ctx(rt: Runtime, a: { project_root?: string; project?: string }, o: InvokeOpts): Promise<store.Ctx> {
  return { rt, project: await resolveProject(rt, a, { discover: o.discover }) };
}
const tool = <S extends z.ZodRawShape>(t: Omit<Tool, "shape" | "run"> & { shape: S; run: (rt: Runtime, a: z.infer<z.ZodObject<S>>, o: InvokeOpts) => Promise<unknown> }): Tool => t as unknown as Tool;
const withSel = <S extends z.ZodRawShape>(s: S) => ({ ...selector, ...s });

export const TOOLS: Tool[] = [
  tool({
    name: "chiron_project_init", title: "Initialize a Chiron project", annotations: idem,
    description: "Create .chiron/ inside an existing directory the user chose. Creates only Chiron metadata; never touches other files. Idempotent: on an initialized project it returns created: false (and which requested fields differ) and changes nothing.",
    shape: { project_root: z.string().min(1), name: z.string().min(1).max(200), objective: z.string().min(1).max(2000) },
    run: async (rt, a) => { const r = await initProject(rt, a); return { created: r.created, project_id: r.project.meta.id, root: r.project.root, ...(r.differs ? { differs: r.differs } : {}) }; },
  }),
  tool({
    name: "chiron_project_status", title: "Project status", annotations: read,
    description: "Counts of records and any corrupt files found. Use first to confirm the project is readable.",
    shape: withSel({}), run: async (rt, a, o) => store.projectStatus(await ctx(rt, a, o)),
  }),
  tool({
    name: "chiron_project_register", title: "Register project in the user registry", annotations: idem,
    description: "Add a project to the optional user-level registry so it can be selected by alias. Reversible with chiron_project_unregister.",
    shape: { project_root: z.string().min(1), alias: slug.optional(), default: z.boolean().default(false).describe("Use this project when a call names none.") },
    run: async (rt, a) => registerProject(rt, a.project_root, a.alias, a.default),
  }),
  tool({
    name: "chiron_project_unregister", title: "Remove project from the registry", annotations: { ...idem, destructiveHint: false },
    description: "Remove a registry entry only. The project directory and its .chiron/ data are not touched.",
    shape: { project: z.string().min(1) }, run: async (rt, a) => unregisterProject(rt, a.project),
  }),
  tool({
    name: "chiron_competency_upsert", title: "Add or update a competency", annotations: idem,
    description: "Define a competency (a small, observable skill) in competencies.yaml. Comments in that file are preserved.",
    shape: withSel({ id: slug, name: z.string().min(1).max(200), description: z.string().max(2000).optional(), prerequisites: z.array(slug).optional() }),
    run: async (rt, a, o) => store.upsertCompetency(await ctx(rt, a, o), a.id, a),
  }),
  tool({
    name: "chiron_activity_create", title: "Create an activity", annotations: append,
    description: "Record a task (diagnostic, practice, transfer, investigation; spaced reviews go through review_record). Keep tasks short. Set scaffold honestly: a worked_example evidences at most explanation and a completion task at most guided_application. If it has a challenge file, write that file first and pass its project-relative path.",
    shape: withSel({
      title: z.string().min(1).max(300), kind: z.enum(ACTIVITY_KINDS), role: z.enum(ROLES).default("practice"),
      scaffold: z.enum(SCAFFOLDS).default("full_problem").describe("worked_example (solution shown, learner explains), completion (partial solution to finish), full_problem."),
      transfer_distance: z.enum(TRANSFER_DISTANCE).optional().describe("For role=transfer: near (same kind of problem, new surface) or far (new context or representation)."),
      goal: z.string().min(1).max(2000), success_condition: z.string().min(1).max(2000),
      competencies: z.array(slug).default([]).describe("At least one, unless uncategorized is true."),
      uncategorized: z.boolean().default(false).describe("Set only for work that genuinely belongs to no competency; it then counts toward none."),
      challenge_file: z.string().max(512).optional(),
      sources: z.array(sourceRef).default([]),
      transfer_of: recordId.optional().describe("Activity this one transfers (a new context for the same competency)."), follows: recordId.optional(),
    }),
    run: async (rt, a, o) => {
      const { project_root: _r, project: _p, transfer_of, follows, ...rest } = a;
      return store.createActivity(await ctx(rt, a, o), { ...rest, relations: { ...(transfer_of ? { transfer_of } : {}), ...(follows ? { follows } : {}) } } as never);
    },
  }),
  tool({
    name: "chiron_activity_list", title: "List activities", annotations: read,
    description: "Activities newest first, with derived status open/attempted/assessed.",
    shape: withSel({ competency: slug.optional(), status: z.enum(["open", "attempted", "assessed"]).optional(), limit: z.number().int().min(1).max(200).default(50) }),
    run: async (rt, a, o) => store.listActivities(await ctx(rt, a, o), a),
  }),
  tool({
    name: "chiron_activity_get", title: "Get an activity", annotations: read,
    description: "One activity with its attempts, assessments and the current state (current/changed/missing) of each referenced file.",
    shape: withSel({ id: recordId }), run: async (rt, a, o) => store.getActivity(await ctx(rt, a, o), a.id),
  }),
  tool({
    name: "chiron_attempt_record", title: "Record an attempt", annotations: append,
    description: "Record what the learner submitted, with an honest assistance label (none, hint, pair_programming, generated, unknown), the number of hints, and whether it was observed or user-reported. Capture the learner's own confidence before giving any feedback. Files are referenced and hashed in place. Retrying with the same client_ref returns the existing attempt.",
    shape: withSel({
      activity_id: recordId, type: z.enum(["explanation", "prediction", "solution", "derivation", "code", "critique", "experiment_report", "retrieval"]),
      summary: z.string().min(1).max(8000), fidelity: z.enum(["verbatim", "summary", "files_only"]),
      assistance_level: z.enum(ASSISTANCE), assistance_evidence: z.enum(ASSISTANCE_EVIDENCE), assistance_notes: z.string().max(1000).optional(),
      hints: z.number().int().min(0).max(100).optional().describe("How many hints were given. A hint that reveals the answer makes the attempt 'generated'."),
      self_confidence: confidenceInput.optional().describe("The learner's confidence in their answer (0-100, or guessing/unsure/maybe/fairly sure/certain), asked before feedback."),
      predicted_outcome: z.enum(["meets", "partially_meets", "does_not_meet"]).optional().describe("The learner's prediction of the assessment, asked before feedback."),
      reflection: z.string().max(2000).optional().describe("The learner's own words on what was hard or what they would change."),
      artifacts, started_at: isoTimestamp.optional(), submitted_at: isoTimestamp.optional(), client_ref: z.string().max(100).optional(),
    }),
    run: async (rt, a, o) => {
      const c = await ctx(rt, a, o);
      return store.recordAttempt(c, {
        activity_id: a.activity_id, type: a.type, summary: a.summary, fidelity: a.fidelity,
        assistance: { level: a.assistance_level, evidence: a.assistance_evidence, ...(a.hints !== undefined ? { hints: a.hints } : {}), ...(a.assistance_notes ? { notes: a.assistance_notes } : {}) },
        ...(a.self_confidence !== undefined || a.predicted_outcome || a.reflection
          ? { self_assessment: { ...(a.self_confidence !== undefined ? { confidence_pct: a.self_confidence } : {}), ...(a.predicted_outcome ? { predicted_outcome: a.predicted_outcome } : {}), ...(a.reflection ? { reflection: a.reflection } : {}) } }
          : {}),
        artifacts: a.artifacts as ArtifactSpec[], ...(a.started_at ? { started_at: a.started_at } : {}),
        submitted_at: a.submitted_at ?? iso(c.rt.clock.now()), ...(a.client_ref ? { client_ref: a.client_ref } : {}),
      } as never);
    },
  }),
  tool({
    name: "chiron_attempt_get", title: "Get an attempt", annotations: read,
    description: "One attempt with file currency and the assessments that cite it.",
    shape: withSel({ id: recordId }), run: async (rt, a, o) => store.getAttempt(await ctx(rt, a, o), a.id),
  }),
  tool({
    name: "chiron_assessment_record", title: "Record an assessment", annotations: append,
    description: "Append an evidence-based assessment of one or more attempts. Never overwrites; to revise, record a new one with supersedes. Rules are enforced: a test_result basis needs a check that really ran, level cannot exceed what the assistance and task scaffold allow, unreadable work is inconclusive, a partial or failed outcome needs a next step, a misconception closes only via resolved_misconceptions, and verified/unverified must be stated. Pins the SHA-256 of the files assessed.",
    shape: withSel({
      activity_id: recordId, attempt_ids: z.array(recordId).min(1), supersedes: recordId.optional(),
      artifacts: z.array(artifactSpec).max(20).optional().describe("Files assessed. Defaults to the files the attempts referenced, hashed as they are now."),
      preserve: z.boolean().optional(), assessment: assessmentBody,
    }),
    run: async (rt, a, o) => store.recordAssessment(await ctx(rt, a, o), { activity_id: a.activity_id, attempt_ids: a.attempt_ids, supersedes: a.supersedes, artifacts: a.artifacts as ArtifactSpec[] | undefined, preserve: a.preserve, body: withCheckTimes(a.assessment, iso(rt.clock.now())) }),
  }),
  tool({
    name: "chiron_progress", title: "Evidence-based progress", annotations: read,
    description: "Per-competency level reached (capped by assistance and scaffold) and whether it is corroborated by more than one task; independence (unassisted transfer), retention (unassisted success a day or more later) and whether a mastery claim is supported; misconceptions, unmet prerequisites, the learner's confidence calibration, uncertainty, and the suggested next step with its rationale. No scores.",
    shape: withSel({ competency: slug.optional() }), run: async (rt, a, o) => store.getProgress(await ctx(rt, a, o), a.competency),
  }),
  tool({
    name: "chiron_review_queue", title: "Review queue", annotations: read,
    description: "Competencies due for spaced retrieval, most overdue first. Intervals expand with unassisted recall, step back on partial recall and restart after forgetting.",
    shape: withSel({ include_not_due: z.boolean().default(false) }), run: async (rt, a, o) => store.getReviewQueue(await ctx(rt, a, o), a.include_not_due),
  }),
  tool({
    name: "chiron_review_record", title: "Record a review", annotations: append,
    description: "Record a spaced-review result from the learner's first unaided try (recalled, partial, forgot), the assistance used and their confidence before the answer was revealed. Only unassisted recall lengthens the interval; generated answers count as forgot. Returns the next due date.",
    shape: withSel({
      competency: slug, activity_id: recordId.optional(), performed_at: isoTimestamp.optional(), outcome: z.enum(["recalled", "partial", "forgot"]),
      assistance: z.enum(ASSISTANCE), confidence: confidenceInput.optional().describe("The learner's confidence before the answer was revealed (0-100 or a word)."), transfer_probe: z.boolean().default(false), notes: z.string().max(2000).optional(), artifacts,
    }),
    run: async (rt, a, o) => {
      const c = await ctx(rt, a, o);
      const { project_root: _r, project: _p, confidence, ...rest } = a;
      return store.recordReview(c, { ...rest, ...(confidence !== undefined ? { confidence_pct: confidence } : {}), performed_at: a.performed_at ?? iso(c.rt.clock.now()) } as never);
    },
  }),
  tool({
    name: "chiron_rediscovery_record", title: "Record a rediscovery", annotations: append,
    description: "Record an independently reconstructed result with an honest novelty status. This is never a publishable claim; known_prior_art requires a literature match that was actually read.",
    shape: withSel({ rediscovery: rediscoveryBody, artifacts }),
    run: async (rt, a, o) => store.recordRediscovery(await ctx(rt, a, o), { body: a.rediscovery, artifacts: a.artifacts as ArtifactSpec[] }),
  }),
  tool({
    name: "chiron_export_summary", title: "Export a summary", annotations: read,
    description: "Neutral Markdown summary with references, hashes and provenance. Returned as text; nothing is written or sent.",
    shape: withSel({}), run: async (rt, a, o) => store.exportSummary(await ctx(rt, a, o)),
  }),
  tool({
    name: "chiron_resume", title: "Resume where you left off", annotations: read,
    description: "Recover the state for a new session: last attempt and assessment, open activities, unresolved errors, due reviews, the next task, and files the learner can open (flagged if changed since assessed).",
    shape: withSel({}), run: async (rt, a, o) => store.resume(await ctx(rt, a, o)),
  }),
];

export type Outcome = { ok: true; data: unknown } | { ok: false; error: { code: string; message: string; hint?: string } };

export function findTool(name: string): Tool | undefined { return TOOLS.find((t) => t.name === name); }

export async function invoke(rt: Runtime, name: string, raw: unknown, opts: InvokeOpts): Promise<Outcome> {
  const t = findTool(name);
  if (!t) return { ok: false, error: { code: "NOT_FOUND", message: `unknown tool ${name}` } };
  try {
    const parsed = z.object(t.shape).strict().safeParse(raw ?? {});
    if (!parsed.success) throw new ChironError("INVALID_INPUT", parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; "));
    return { ok: true, data: await t.run(rt, parsed.data, opts) };
  } catch (e) {
    if (e instanceof ChironError) return { ok: false, error: { code: e.code, message: e.message, ...(e.hint ? { hint: e.hint } : {}) } };
    return { ok: false, error: { code: "IO_ERROR", message: e instanceof Error ? e.message : String(e) } };
  }
}
