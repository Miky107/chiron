import { z } from "zod";
import { iso } from "../core/clock.js";
import { ACTIVITY_KINDS, ROLES, ASSISTANCE, ASSISTANCE_EVIDENCE, ERROR_CAUSES, SCAFFOLDS, SUPERSEDE_REASONS, timeLimitS, confidenceInput, TRANSFER_DISTANCE, assessmentBody, isoTimestamp, recordId, rediscoveryBody, slug, sourceRef } from "../domain/schema.js";
import type { ArtifactSpec } from "../storage/artifacts.js";
import * as store from "../storage/store.js";
import { closeActivity, endSession, recordHint, startSession, supersedeAttempt } from "../storage/study.js";
import { append, artifacts, artifactSpec, ctx, idem, read, tool, withCheckTimes, withSel, type Tool } from "./common.js";

const rung = z.number().int().min(0).max(4).describe("Hint ladder rung: 0 restate_goal (ask the learner to restate the goal and their attempt), 1 point_to_idea (a pointer or question), 2 strategy (name the concept, principle or strategy), 3 partial_step (a targeted partial step or analogous worked example), 4 bottom_out (the answer).");

/** The study loop: sessions, activities, attempts, hints, assessments and reviews. */
export const STUDY_TOOLS: Tool[] = [
  tool({
    name: "chiron_session_start", title: "Start or resume a study session", annotations: append,
    description: "Open a session (optionally for a goal and a planned length) and get today's plan. If this host has a session open and active within 3 hours it is resumed; an older one is closed as inferred first. Pass the session_id to later attempts, reviews and hints so same-session requeues and hint scoping work.",
    shape: withSel({ goal_id: recordId.optional(), host: z.string().max(100).optional().describe("Which client is running the session, e.g. 'claude-code'."), planned_min: z.number().int().min(1).max(600).optional() }),
    run: async (rt, a, o) => startSession(await ctx(rt, a, o), a),
  }),
  tool({
    name: "chiron_session_end", title: "End a study session", annotations: append,
    description: "Close a session. Before calling: run a closing retrieval (the learner writes the key ideas from memory; pass their own words, unedited, as closing_recall) and ask when and where they will study next. Returns minutes, counts and warnings for anything skipped.",
    shape: withSel({
      session_id: recordId, end_reason: z.enum(["done", "budget", "learner_stopped", "interrupted"]).default("done"),
      next_intention_when: z.string().min(1).max(200).optional(), next_intention_where: z.string().max(200).optional(),
      learner_share: z.number().min(0).max(1).optional().describe("Rough share of the session the learner spent producing answers or code (0-1)."), note: z.string().max(2000).optional(),
      closing_recall: z.string().max(4000).optional().describe("The learner's closing retrieval in their own words, written from memory; never your summary."),
    }),
    run: async (rt, a, o) => endSession(await ctx(rt, a, o), a),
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
      time_limit_s: timeLimitS.optional().describe("Optional timed practice: seconds allowed. An attempt over it is graded at most Hard even when correct."),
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
    description: "Activities newest first, with derived status open/attempted/assessed. Returns the 25 newest by default (limit up to 200); total counts every match.",
    shape: withSel({ competency: slug.optional(), status: z.enum(["open", "attempted", "assessed"]).optional(), limit: z.number().int().min(1).max(200).default(25) }),
    run: async (rt, a, o) => store.listActivities(await ctx(rt, a, o), a),
  }),
  tool({
    name: "chiron_activity_get", title: "Get an activity", annotations: read,
    description: "One activity with its attempts, assessments, attached evidence (scans and PDFs with their full transcriptions) and the current state (current/changed/missing) of each referenced file.",
    shape: withSel({ id: recordId }), run: async (rt, a, o) => store.getActivity(await ctx(rt, a, o), a.id),
  }),
  tool({
    name: "chiron_activity_close", title: "Close an activity", annotations: idem,
    description: "Mark an activity completed, abandoned or superseded (by replaced_by) so the planner stops offering it. Its records stay; closing twice returns the first close.",
    shape: withSel({ activity_id: recordId, status: z.enum(["completed", "abandoned", "superseded"]), reason: z.string().min(1).max(1000), replaced_by: recordId.optional() }),
    run: async (rt, a, o) => closeActivity(await ctx(rt, a, o), a),
  }),
  tool({
    name: "chiron_hint_record", title: "Record a hint", annotations: append,
    description: "Record every hint in the same turn you give it, including a pointer after a wrong attempt and each repeated 'just give me the answer' request. Ladder: 0 restate the goal, 1 point to the relevant idea, 2 name the concept, principle or strategy, 3 give a targeted partial step, 4 bottom-out (the answer). Climb one rung at a time from the smallest that unblocks the learner; a skipped rung is warned. Record the rung of the most direct content you gave: walking through a case is rung 3, not a pointer. The summary says what you said, not what the learner did. after_attempt is checked against the attempts on record. The next attempt or review on the same activity or item is labelled from the highest rung recorded.",
    shape: withSel({
      session_id: recordId.optional(), activity_id: recordId.optional(), item_id: recordId.optional(), competency: slug.optional(),
      rung, requested_by: z.enum(["learner", "agent"]).default("learner"), after_attempt: z.boolean().default(false).describe("The learner had already tried before this hint."),
      summary: z.string().min(1).max(1000).describe("What the hint said, briefly."),
    }),
    run: async (rt, a, o) => recordHint(await ctx(rt, a, o), a),
  }),
  tool({
    name: "chiron_attempt_record", title: "Record an attempt", annotations: append,
    description: "Record what the learner submitted, with an honest assistance label (none, hint, pair_programming, generated, unknown) and whether it was observed or user-reported. Capture the learner's own confidence before giving any feedback. Hints recorded with chiron_hint_record since the previous attempt raise the label automatically. A retry on the same study day is not a first try. Files are referenced and hashed in place. Retrying with the same client_ref returns the existing attempt. Pass item_id whenever the work answers a stored item, and create an activity first (item ids never go in activity_id). Work that contains an agent-written reference (an item key or a lab's reference file) is recorded as generated.",
    shape: withSel({
      activity_id: recordId, type: z.enum(["explanation", "prediction", "solution", "derivation", "code", "critique", "experiment_report", "retrieval"]),
      summary: z.string().min(1).max(8000), fidelity: z.enum(["verbatim", "summary", "files_only"]).describe("verbatim only when summary is the learner's exact text; otherwise summary."),
      assistance_level: z.enum(ASSISTANCE).describe("unknown unless you saw the help or the learner said what help they used."),
      assistance_evidence: z.enum(ASSISTANCE_EVIDENCE).describe("observed: you saw it; user_reported: the learner said it (quote them in assistance_notes); unknown otherwise."),
      assistance_notes: z.string().max(1000).optional(),
      hints: z.number().int().min(0).max(100).optional().describe("How many hints were given. A hint that reveals the answer makes the attempt 'generated'."),
      hint_max_rung: rung.optional().describe("Highest hint rung given before submission, if not recorded with chiron_hint_record."),
      bottom_out: z.boolean().optional().describe("The answer was shown before the learner submitted (rung 4)."),
      session_id: recordId.optional(), item_id: recordId.optional(),
      elapsed_s: z.number().min(0).max(86_400).optional().describe("Measured seconds the learner worked (timed practice). Compared with the item's or activity's time_limit_s, or time_limit_s here."),
      time_limit_s: timeLimitS.optional().describe("Limit for this attempt when neither the item nor the activity has one."),
      cause: z.enum(ERROR_CAUSES).optional().describe("When the work missed: why (concept gap, procedure error, slip, speed, recall failure, other). Ask the learner or judge from the work; leave out when it did not miss."),
      self_confidence: confidenceInput.optional().describe("The learner's confidence in their answer (0-100, or guessing/unsure/maybe/fairly sure/certain), asked before feedback."),
      predicted_outcome: z.enum(["meets", "partially_meets", "does_not_meet"]).optional().describe("The learner's prediction of the assessment, asked before feedback."),
      reflection: z.string().max(2000).optional().describe("The learner's own words on what was hard or what they would change. Ask for it with the confidence question; never write it yourself, leave it out if they gave none."),
      artifacts, started_at: isoTimestamp.optional(), submitted_at: isoTimestamp.optional(), client_ref: z.string().max(100).optional(),
    }),
    run: async (rt, a, o) => {
      const c = await ctx(rt, a, o);
      const opt = <K extends string, V>(k: K, v: V | undefined) => (v !== undefined ? { [k]: v } : {});
      return store.recordAttempt(c, {
        activity_id: a.activity_id, type: a.type, summary: a.summary, fidelity: a.fidelity,
        assistance: { level: a.assistance_level, evidence: a.assistance_evidence, ...opt("hints", a.hints), ...opt("notes", a.assistance_notes), derived_from_hints: false },
        ...(a.self_confidence !== undefined || a.predicted_outcome || a.reflection
          ? { self_assessment: { ...opt("confidence_pct", a.self_confidence), ...opt("predicted_outcome", a.predicted_outcome), ...opt("reflection", a.reflection) } }
          : {}),
        ...opt("session_id", a.session_id), ...opt("item_id", a.item_id), ...opt("elapsed_s", a.elapsed_s), ...opt("time_limit_s", a.time_limit_s), ...opt("cause", a.cause), ...opt("hint_max_rung", a.hint_max_rung), ...opt("bottom_out", a.bottom_out),
        artifacts: a.artifacts as ArtifactSpec[], ...opt("started_at", a.started_at),
        submitted_at: a.submitted_at ?? iso(c.rt.clock.now()), ...opt("client_ref", a.client_ref),
      } as never);
    },
  }),
  tool({
    name: "chiron_attempt_get", title: "Get an attempt", annotations: read,
    description: "One attempt with file currency and the assessments that cite it.",
    shape: withSel({ id: recordId }), run: async (rt, a, o) => store.getAttempt(await ctx(rt, a, o), a.id),
  }),
  tool({
    name: "chiron_attempt_supersede", title: "Withdraw an attempt recorded in error", annotations: idem,
    description: "Mark an attempt as entered in error, mislabelled, pointing at the wrong files, or a duplicate. It stops counting everywhere; the file stays. Assessments citing it are returned and flagged cites_superseded.",
    shape: withSel({ attempt_id: recordId, reason: z.enum(SUPERSEDE_REASONS), replacement_id: recordId.optional(), note: z.string().max(1000).optional() }),
    run: async (rt, a, o) => supersedeAttempt(await ctx(rt, a, o), a),
  }),
  tool({
    name: "chiron_assessment_record", title: "Record an assessment", annotations: append,
    description: "Append an evidence-based assessment of one or more attempts. Never overwrites; to revise, record a new one with supersedes. Rules are enforced: a test_result basis needs a check that really ran, level cannot exceed what the assistance and task scaffold allow, unreadable work is inconclusive, a partial or failed outcome needs a next step, a misconception closes only via resolved_misconceptions (a tag of this activity's competencies, or competency:tag), and verified/unverified must be stated. For failed or partial work covering several competencies, failed_competencies is required. independent_solution or higher on an attempt the learner called a guess (confidence under 50) needs reasoning assessed. List in verified only what a recorded check or your own reading of the work actually showed. Pins the SHA-256 of the files assessed.",
    shape: withSel({
      activity_id: recordId, attempt_ids: z.array(recordId).min(1), supersedes: recordId.optional(),
      artifacts: z.array(artifactSpec).max(20).optional().describe("Files assessed. Defaults to the files the attempts referenced, hashed as they are now."),
      preserve: z.boolean().optional(), assessment: assessmentBody,
    }),
    run: async (rt, a, o) => store.recordAssessment(await ctx(rt, a, o), { activity_id: a.activity_id, attempt_ids: a.attempt_ids, supersedes: a.supersedes, artifacts: a.artifacts as ArtifactSpec[] | undefined, preserve: a.preserve, body: withCheckTimes(a.assessment, iso(rt.clock.now())) }),
  }),
  tool({
    name: "chiron_review_record", title: "Record a review", annotations: append,
    description: "Record a retrieval result from the learner's first try (recalled, partial, forgot), with their confidence asked before the answer was revealed and the highest hint rung used. A confident failure (75%+) needs misconception_tag or no_misconception_reason. Hints recorded for the item raise the rung; a revealed answer counts as forgot. Returns the FSRS grade, memory state, next due date, whether to requeue it this session, and any hypercorrection follow-up.",
    shape: withSel({
      competency: slug, activity_id: recordId.optional(), item_id: recordId.optional(), session_id: recordId.optional(), performed_at: isoTimestamp.optional(),
      outcome: z.enum(["recalled", "partial", "forgot"]), assistance: z.enum(ASSISTANCE).default("none"),
      confidence: confidenceInput.optional().describe("The learner's confidence before the answer was revealed (0-100 or a word)."),
      hint_rung: rung.optional(), latency_s: z.number().min(0).max(86_400).optional().describe("Measured seconds to answer. Over the item's time_limit_s (or time_limit_s here) a correct recall is graded at most Hard."),
      time_limit_s: timeLimitS.optional(), cause: z.enum(ERROR_CAUSES).optional().describe("For partial or forgot: why it was missed (concept, procedure, slip, speed, recall, other)."), method_chosen: slug.optional().describe("For method-identification prompts: the competency the learner picked."),
      accept_easy: z.boolean().optional().describe("The learner judged it easy; honoured only for unaided recall."),
      misconception_tag: z.string().regex(/^[a-z0-9][a-z0-9_.-]{1,60}$/).optional(), no_misconception_reason: z.string().min(1).max(500).optional(),
      transfer_probe: z.boolean().default(false), notes: z.string().max(2000).optional(), artifacts,
      elaboration: z.enum(["met", "missed"]).optional().describe("For a plan entry with elaborate: true, whether the learner's why/when-it-fails answer covered the key ideas. It does not change the grade."),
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
];
