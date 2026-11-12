import { z } from "zod";
import { isoTimestamp, recordId, slug } from "../domain/schema.js";
import * as store from "../storage/store.js";
import { getPlan } from "../storage/study.js";
import { exportEvents } from "../storage/views.js";
import { ctx, read, tool, withSel, type Tool } from "./common.js";

/** Read models: plan, progress, resume and exports. */
export const PROGRESS_TOOLS: Tool[] = [
  tool({
    name: "chiron_plan", title: "What to study next, today or this week", annotations: read,
    description: "The planner. horizon=next gives the one next step plus alternatives; today gives a budgeted session (opening retrieval, due reviews interleaved, drills, open work, new material only when the success band and backlog allow, closing retrieval); week forecasts seven days. Every entry carries the rule and reason that put it there; deferred work says why.",
    shape: withSel({ horizon: z.enum(["next", "today", "week"]).default("next"), goal_id: recordId.optional(), budget_min: z.number().int().min(5).max(600).optional(), session_id: recordId.optional() }),
    run: async (rt, a, o) => getPlan(await ctx(rt, a, o), a),
  }),
  tool({
    name: "chiron_progress", title: "Evidence-based progress", annotations: read,
    description: "view=competencies (default): per competency the memory status (learning, acquired, retained, durable, independent, mastered), the mastery conditions still missing, level reached (capped by assistance and scaffold), misconceptions, unmet prerequisites and the suggested next step; plus goals and rediscoveries. view=calibration: Brier score, calibration curve, overconfidence and pending confident-error follow-ups. view=scheduler: each memory unit's stability, difficulty, recall probability and due date. view=timeline: recent events. No scores.",
    shape: withSel({ competency: slug.optional(), view: z.enum(["competencies", "calibration", "timeline", "scheduler"]).default("competencies"), limit: z.number().int().min(1).max(1000).optional() }),
    run: async (rt, a, o) => store.getProgress(await ctx(rt, a, o), a.competency, a.view, a.limit),
  }),
  tool({
    name: "chiron_resume", title: "Resume where you left off", annotations: read,
    description: "Recover the state for a new session: last attempt and assessment, open activities, unresolved errors, due reviews, the planner's next step, and files the learner can open (flagged if changed since assessed).",
    shape: withSel({}), run: async (rt, a, o) => store.resume(await ctx(rt, a, o)),
  }),
  tool({
    name: "chiron_export", title: "Export records", annotations: read,
    description: "format=markdown: a neutral summary with references, hashes and provenance. format=ndjson: every record as one JSON line, oldest first (since and limit page through it). Returned as text; nothing is written or sent.",
    shape: withSel({ format: z.enum(["markdown", "ndjson"]).default("markdown"), since: isoTimestamp.optional(), limit: z.number().int().min(1).max(100_000).default(10_000) }),
    run: async (rt, a, o) => { const c = await ctx(rt, a, o); return a.format === "ndjson" ? exportEvents(c, a) : store.exportSummary(c); },
  }),
  tool({
    name: "chiron_review_queue", title: "Review queue", annotations: read,
    description: "Deprecated: use chiron_plan (horizon next or today). Competencies due for spaced retrieval under the old fixed ladder, most overdue first.",
    shape: withSel({ include_not_due: z.boolean().default(false) }), run: async (rt, a, o) => store.getReviewQueue(await ctx(rt, a, o), a.include_not_due),
  }),
  tool({
    name: "chiron_export_summary", title: "Export a summary", annotations: read,
    description: "Deprecated: use chiron_export with format markdown. Neutral Markdown summary with references, hashes and provenance.",
    shape: withSel({}), run: async (rt, a, o) => store.exportSummary(await ctx(rt, a, o)),
  }),
];
