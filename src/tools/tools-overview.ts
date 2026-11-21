import { z } from "zod";
import { recordId, slug } from "../domain/schema.js";
import { overview } from "../storage/overview.js";
import { examBuild } from "../storage/practice-set.js";
import { ctx, read, tool, withSel, type Tool } from "./common.js";

/** Cross-project overview and the periodic exam. Both are read-only. */
export const OVERVIEW_TOOLS: Tool[] = [
  tool({
    name: "chiron_overview", title: "All registered projects at a glance", annotations: read,
    description: "Read-only, across every registered project in one call: per project the reviews due now (est_review_min), days since the last study, the planner's next step and the run of consecutive study days. Use it when the learner asks what is due across everything they study. A project that cannot be read is listed with its error; the rest are still reported. It never writes and does not select a project.",
    shape: withSel({}),
    run: async (rt) => overview(rt),
  }),
  tool({
    name: "chiron_exam_build", title: "Assemble a mixed, unaided exam", annotations: read,
    description: "A periodic exam: vetted stored items across the competencies in scope (a goal, or the named competencies), one competency after another in turn, no hints and no memory-state ordering. It carries the rules the exam must follow (no hints or cues, no feedback until the last item, record each response with chiron_item_check passing session_id and elapsed_s, hint rung stays 0) and a total time (each item's time_limit_s, else its estimate). Writes nothing; responses recorded with chiron_item_check are the evidence. Lists gaps where items are missing or unvetted.",
    shape: withSel({ competencies: z.array(slug).optional(), goal_id: recordId.optional(), size: z.number().int().min(2).max(40).default(10) }),
    run: async (rt, a, o) => examBuild(await ctx(rt, a, o), { ...a, mode: "interleaved" }),
  }),
];
