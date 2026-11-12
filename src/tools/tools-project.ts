import { z } from "zod";
import { WEEKDAYS, isoDate, recordId, slug } from "../domain/schema.js";
import { initProject, registerProject, unregisterProject } from "../storage/project.js";
import * as store from "../storage/store.js";
import { setGoal } from "../storage/study.js";
import { ctx, idem, read, tool, withSel, type Tool } from "./common.js";

/** Project lifecycle, competencies and goals. */
export const PROJECT_TOOLS: Tool[] = [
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
    name: "chiron_goal_set", title: "Set or revise a study goal", annotations: { ...idem, idempotentHint: false },
    description: "Create a goal (title, competencies, optional target date, daily budget, study days, desired retention, and when/where the learner will study), or revise one by goal_id. A revision is a new record that supersedes the old one; set status to paused, done or abandoned to stop planning for it. The planner budgets and orders work from active goals.",
    shape: withSel({
      goal_id: recordId.optional().describe("Revise this goal; omit to create a new one."),
      title: z.string().min(1).max(300).optional(), competencies: z.array(slug).min(1).optional(),
      target_date: isoDate.optional().describe("YYYY-MM-DD. Intervals are capped so reviews land before it."), clear_target_date: z.boolean().optional(),
      daily_budget_min: z.number().int().min(5).max(600).optional(), weekly_budget_min: z.number().int().min(10).max(5000).optional(),
      study_days: z.array(z.enum(WEEKDAYS)).min(1).optional(), desired_retention: z.number().min(0.8).max(0.95).optional(),
      intention_when: z.string().min(1).max(200).optional().describe("When the learner will study, in their words (e.g. 'weekdays after lunch')."),
      intention_where: z.string().max(200).optional(), status: z.enum(["active", "paused", "done", "abandoned"]).optional(),
    }),
    run: async (rt, a, o) => { const { project_root: _r, project: _p, ...rest } = a; return setGoal(await ctx(rt, a, o), rest); },
  }),
];
