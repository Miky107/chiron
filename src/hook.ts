import { findProjectUp, resolveProject, type Runtime } from "./storage/project.js";
import { resume } from "./storage/resume.js";

// SessionStart hook (design §17.5): at most two factual lines about the default project, nothing when no
// project resolves, never a write, never a failure. Facts only, no nudging (LEARNING_SCIENCE.md §15).

const BUDGET_MS = 1500;

export async function sessionStartLines(rt: Runtime): Promise<string[]> {
  // The project of the folder the session opened in comes before the registry default: a learner in their calculus
  // folder must not be told about the default project (QA round 1). CHIRON_PROJECT_ROOT still wins when set.
  const local = rt.env["CHIRON_PROJECT_ROOT"] ? undefined : await findProjectUp(rt.cwd);
  const project = local ?? (await resolveProject(rt, {}, { discover: true }));
  const r = await resume({ rt, project });
  const s = r.since_last;
  const parts: string[] = [];
  parts.push(s.due_now ? `${s.due_now} review${s.due_now === 1 ? "" : "s"} due (about ${s.est_review_min} min).` : "No reviews due.");
  const goal = r.goals.filter((g) => g.days_left !== null && g.days_left >= 0).sort((a, b) => a.days_left! - b.days_left!)[0];
  if (goal) parts.push(`Goal '${goal.title}' in ${goal.days_left} day${goal.days_left === 1 ? "" : "s"}.`);
  if (s.elapsed_days !== null) parts.push(s.elapsed_days === 0 ? "Last study today." : `Last study ${s.elapsed_days} day${s.elapsed_days === 1 ? "" : "s"} ago.`);
  const lines = [`Study (${project.meta.name}): ${parts.join(" ")}`];
  const open = r.open_sessions.find((o) => o.interrupted);
  if (open) lines.push(`A session opened ${open.started_at.slice(0, 10)} was left open; resume with chiron_resume.`);
  return lines.slice(0, 2);
}

/** Never throws and never takes longer than the budget: an empty result means "say nothing". */
export async function sessionStart(rt: Runtime, budgetMs = BUDGET_MS): Promise<string[]> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<string[]>((res) => { timer = setTimeout(() => res([]), budgetMs); });
  try {
    return await Promise.race([sessionStartLines(rt).catch(() => []), timeout]);
  } finally {
    clearTimeout(timer);
  }
}
