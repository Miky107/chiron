import { ChironError } from "./core/errors.js";
import { findProjectUp, resolveProject, type Runtime } from "./storage/project.js";
import { resume } from "./storage/resume.js";

// SessionStart hook (design §17.5): at most two factual lines about the default project, nothing when no
// project resolves, never a write, never a blocked session. Facts only, no nudging (LEARNING_SCIENCE.md §15).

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

export interface SessionStartResult {
  /** Facts for the model's context; empty means "say nothing". */
  lines: string[];
  /** Shown to the user (the host's `systemMessage`) when the hook could not do its job; absent otherwise. */
  warning?: string;
}

/**
 * Never throws and never takes longer than the budget. No project at all is the normal quiet case; any other failure
 * (an unreadable registry, a default project whose folder is gone, a corrupt file, the budget running out) comes back
 * as a one-line warning so a broken setup is visible instead of silently saying nothing.
 */
export async function sessionStart(rt: Runtime, budgetMs = BUDGET_MS): Promise<SessionStartResult> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<SessionStartResult>((res) => {
    timer = setTimeout(() => res({ lines: [], warning: `chiron: the session-start summary took longer than ${budgetMs} ms and was skipped (run chiron doctor)` }), budgetMs);
  });
  const work = sessionStartLines(rt).then(
    (lines): SessionStartResult => ({ lines }),
    (e): SessionStartResult => {
      if (e instanceof ChironError && e.code === "NO_PROJECT") return { lines: [] };
      const what = e instanceof ChironError ? `${e.code}: ${e.message}` : e instanceof Error ? e.message : String(e);
      return { lines: [], warning: `chiron: the session-start summary failed (${what}); run chiron doctor` };
    },
  );
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
