import { z } from "zod";
import { isoTimestamp, recordId, slug } from "../domain/schema.js";
import * as store from "../storage/store.js";
import { resume } from "../storage/resume.js";
import { getPlan } from "../storage/study.js";
import { exportEvents, progressView } from "../storage/views.js";
import { ctx, read, tool, withSel, type Tool } from "./common.js";
import { orNoStudy } from "./no-study.js";

/** Read models: plan, progress, resume and exports. */
export const PROGRESS_TOOLS: Tool[] = [
  tool({
    name: "chiron_plan", title: "What to study next, today or this week", annotations: read,
    description: "The planner. horizon=next gives the one next step plus alternatives; today gives a budgeted session (opening retrieval, due reviews interleaved, drills, open work, new material only when the success band and backlog allow, closing retrieval); week forecasts seven days. Every entry carries the rule and reason that put it there; deferred work gives its cause in reason (budget, backlog, band, prerequisites, look-alikes) and what to do when it is taken up in step; each week day says why it holds what it holds.",
    shape: withSel({ horizon: z.enum(["next", "today", "week"]).default("next"), goal_id: recordId.optional(), budget_min: z.number().int().min(5).max(600).optional(), session_id: recordId.optional() }),
    run: orNoStudy(async (rt, a, o) => getPlan(await ctx(rt, a, o), a)),
  }),
  tool({
    name: "chiron_progress", title: "Evidence-based progress", annotations: read,
    description: "view=competencies (default): with a competency, or with six or fewer, per competency the memory status (learning, acquired, retained, durable, independent, mastered), the mastery conditions still missing, level reached (capped by assistance and scaffold), misconceptions, unmet prerequisites, the suggested next step and evidence_changed (files edited since the latest assessment, which is then historical); plus goals and rediscoveries; with more competencies and none named, one summary row each (detail: summary; the first 40 unless limit, with competencies_total counting them all). view=calibration: Brier score, calibration curve, overconfidence and pending confident-error follow-ups. view=scheduler: memory units by due date (20 unless limit) with stability, difficulty, recall probability. view=timeline: weekly windows (sessions, minutes, study days kept, first-try retention with n, competencies newly retained or lapsed, transfer passed, passive sessions) with a delta sentence against the previous week, goal status, and the 40 most recent events (limit for more; events_total counts them all). view=outcomes: over the last weeks (default 1), first-try retention after a gap with n against the retention target and the predicted recall (verdict on_target, below, above, or too_few under 20 tries), predicted-vs-observed calibration in bins over four weeks (null under 50), transfer pass rates with their denominators (near, far, probes), effort (minutes, null when no session was ended; minutes per newly retained competency), leeches open, new and cleared, and per goal whether the week forecast puts anything at risk; read the summary as counts with n. No scores, no streaks.",
    shape: withSel({ competency: slug.optional(), view: z.enum(["competencies", "calibration", "timeline", "scheduler", "outcomes"]).default("competencies"), limit: z.number().int().min(1).max(1000).optional(), weeks: z.number().int().min(1).max(12).optional().describe("timeline: how many weekly windows; outcomes: how many weeks to cover (default 1).") }),
    run: async (rt, a, o) => progressView(await ctx(rt, a, o), a),
  }),
  tool({
    name: "chiron_resume", title: "Resume where you left off", annotations: read,
    description: "Call first whenever the learner asks what to study today or next, or where they left off, even when no .chiron/ folder or study is in sight: with none it answers status no_study and what to offer (create one). Otherwise: a neutral opening line, any open or interrupted session, days since last study and reviews due (est_review_min counts the due reviews at 2 min each; plan_today_min is the whole of today's plan, bookends and new material included, the same total chiron_plan horizon today gives), the planner's next step plus two alternatives, stale activities listed apart, open misconceptions per competency, goals with days left, evidence attached to the latest work (transcription excerpts; chiron_activity_get returns them in full), and files (flagged if changed since assessed).",
    shape: withSel({}), run: orNoStudy(async (rt, a, o) => resume(await ctx(rt, a, o))),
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
