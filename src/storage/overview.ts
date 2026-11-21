import { DAY } from "../domain/evidence.js";
import { dueUnits } from "../domain/memory.js";
import { plan, REVIEW_MIN } from "../domain/planner.js";
import { volume } from "../domain/practice-volume.js";
import { iso } from "../core/clock.js";
import { derivedViews } from "./memo.js";
import { loadProject, readRegistry, type Runtime } from "./project.js";
import { loadStudy } from "./study.js";

/**
 * Every registered project in one read: reviews due, the planner's next step and days since last study. It opens each
 * project read-only through the same loaders chiron_resume uses and never writes. A project that cannot be read is
 * reported with its error and does not stop the others.
 */
export async function overview(rt: Runtime) {
  const reg = await readRegistry(rt);
  const now = rt.clock.now();
  const rows = [];
  for (const p of reg.projects) {
    try {
      const project = await loadProject(p.root);
      const { d } = await loadStudy({ rt, project });
      const views = derivedViews(d, now);
      const due = dueUnits(views.states, now);
      const next = plan(d, { now, horizon: "next" }, views).blocks.flatMap((b) => b.entries)[0];
      const times = [...views.trials.map((t) => t.t), ...d.attempts.map((a) => Date.parse(a.submitted_at))].filter((t) => t <= now.getTime());
      const last = times.length ? Math.max(...times) : undefined;
      const vol = volume(d, views.trials, now.getTime());
      rows.push({
        alias: p.alias, project_id: project.meta.id, name: project.meta.name, root: project.root,
        due_now: due.length, est_review_min: due.length * REVIEW_MIN,
        last_study_at: last === undefined ? null : iso(new Date(last)), elapsed_days: last === undefined ? null : Math.floor((now.getTime() - last) / DAY),
        next: next ? { rule: next.rule, target: next.target, ...(next.item_id ? { item_id: next.item_id } : {}), ...(next.activity_id ? { activity_id: next.activity_id } : {}), est_min: next.est_min, reason: next.reason } : null,
        ...(vol.streak.current ? { consecutive_days: vol.streak.current } : {}),
      });
    } catch (e) {
      rows.push({ alias: p.alias, root: p.root, error: e instanceof Error ? e.message : String(e) });
    }
  }
  const due_total = rows.reduce((s, r) => s + ("due_now" in r ? r.due_now : 0), 0);
  return { projects: rows, projects_total: rows.length, due_total, ...(rows.length ? {} : { note: "no registered projects; register one with chiron_project_register or initialize a study with chiron_project_init" }) };
}
