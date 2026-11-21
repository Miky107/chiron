import { z } from "zod";
import { ERROR_CAUSES, itemSchema, recordId, slug, tag } from "../domain/schema.js";
import { checkItemResponse, practiceSet, upsertItem } from "../storage/study.js";
import { append, ctx, read, tool, withSel, type Tool } from "./common.js";

const itemBody = itemSchema.innerType().omit({ schema: true, id: true, project_id: true, created_at: true, supersedes: true, vetted: true })
  .extend({ vetted: z.boolean().optional().describe("Agent-written items are always created unvetted. After the learner's answer is recorded (an attempt or review with item_id; chiron_item_check with session_id writes the review), revise it with item_id and vetted true if the key held up.") });

/** Practice items: authored prompts with keys the server checks, and short interleaved sets. */
export const ITEM_TOOLS: Tool[] = [
  tool({
    name: "chiron_item_upsert", title: "Add or revise a practice item", annotations: append,
    description: "Store a retrieval or practice item for a competency: prompt, kind, a check key (exact, numeric, choice, order, tests or rubric) and its variant family and surface features. Revising (item_id) appends a new version that replaces the old. Agent-written items are stored unvetted, whatever vetted says, and never support a mastery claim until a revision after the learner's try vets them. The prompt you show must describe how the item is really graded: only tests items run hidden cases. Keys live in the learner's own project, so they are out of view, not secret. Returns warnings when the competency lacks variants, surface variety or a compare_cases item.",
    shape: withSel({ item_id: recordId.optional().describe("Revise this item."), item: itemBody }),
    run: async (rt, a, o) => upsertItem(await ctx(rt, a, o), { item_id: a.item_id, item: a.item as never }),
  }),
  tool({
    name: "chiron_item_check", title: "Check a response against an item's key", annotations: append,
    description: "Grade the learner's response without showing the key. exact, numeric, choice and order items return a verdict (and wrong positions for ordering). rubric and tests items return no verdict: you judge the response against the agent_only keys (never show them before the learner answers) and give no requeue. reveal=true shows the answer only after a non-blank try, is logged as a bottom-out hint, and always returns a requeue (a variant when one exists). An incorrect result asks for a requeue later in the session. With session_id the check is also the review of record: the item's schedule and the session's requeue come from it.",
    shape: withSel({
      item_id: recordId, response: z.string().max(8000).optional(), order: z.array(z.number().int().min(0)).max(80).optional().describe("For order items: the line indexes in the learner's order."),
      reveal: z.boolean().default(false), session_id: recordId.optional().describe("The open session. With it, a verdict or a reveal is recorded as a review of the item (correct: recalled; incorrect or revealed: forgot), so requeues and the schedule survive; do not also call chiron_review_record for the same answer."),
      confidence_pct: z.number().int().min(0).max(100).optional().describe("The learner's confidence before checking, stored on the review."),
      misconception_tag: tag.optional().describe("Required with session_id when a confident (>= 80%) answer is wrong, unless no_misconception_reason is given."),
      no_misconception_reason: z.string().min(1).max(500).optional(),
      elapsed_s: z.number().min(0).max(86_400).optional().describe("Measured seconds the learner took. Over the item's time_limit_s a correct answer is recorded as over time and graded at most Hard."),
      cause: z.enum(ERROR_CAUSES).optional().describe("When the answer was wrong: why (concept, procedure, slip, speed, recall, other), stored on the review."),
    }),
    run: async (rt, a, o) => checkItemResponse(await ctx(rt, a, o), a),
  }),
  tool({
    name: "chiron_practice_set", title: "Build a practice set", annotations: read,
    description: "A short set of stored items: due units first, capped per competency, interleaved across look-alike competencies once each is known (each entry says whether to name the method first). Within a competency, items that repair the dominant cause of recent misses (focus, target_cause) come first, then those closest to, at or just above, the competency's difficulty target (difficulty, target_difficulty). Timed items carry time_limit_s. Lists gaps where more variants should be authored.",
    shape: withSel({ competencies: z.array(slug).optional(), goal_id: recordId.optional(), size: z.number().int().min(1).max(30).default(6), mode: z.enum(["auto", "interleaved", "blocked"]).default("auto") }),
    run: async (rt, a, o) => practiceSet(await ctx(rt, a, o), a),
  }),
];
