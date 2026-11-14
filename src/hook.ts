import { spawn } from "node:child_process";
import { ChironError } from "./core/errors.js";
import { findProjectUp, resolveProject, type Runtime } from "./storage/project.js";
import { resume } from "./storage/resume.js";

// SessionStart hook (design §17.5): at most one factual line about the default project, nothing when no
// project resolves, never a write, never a blocked or hung session. Facts only, no nudging (LEARNING_SCIENCE.md §15).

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
  const open = r.open_sessions.find((o) => o.interrupted);
  if (open) parts.push(`A session opened ${open.started_at.slice(0, 10)} was left open; resume with chiron_resume.`);
  // One short line at most (docs/SCOPE.md): a session that opens on a study project learns it exists, nothing more.
  return [`Study (${project.meta.name}): ${parts.join(" ")}`];
}

export interface SessionStartResult {
  /** Facts for the model's context; empty means "say nothing". */
  lines: string[];
  /** Shown to the user (the host's `systemMessage`) when the hook could not do its job; absent otherwise. */
  warning?: string;
}

/**
 * Never throws. No project at all is the normal quiet case; any other failure (an unreadable registry, a default
 * project whose folder is gone, a corrupt file) comes back as a one-line warning so a broken setup is visible instead
 * of silently saying nothing. It has no time limit of its own: `sessionStartWithin` runs it in a child process.
 */
export async function sessionStart(rt: Runtime): Promise<SessionStartResult> {
  try {
    return { lines: await sessionStartLines(rt) };
  } catch (e) {
    if (e instanceof ChironError && e.code === "NO_PROJECT") return { lines: [] };
    const what = e instanceof ChironError ? `${e.code}: ${e.message}` : e instanceof Error ? e.message : String(e);
    return { lines: [], warning: `chiron: the session-start summary failed (${what}); run chiron doctor` };
  }
}

/**
 * Runs `node <args>` (the CLI's hidden `hook session-start-summary`, which prints one `SessionStartResult` as JSON)
 * and returns its result, or a warning once `budgetMs` passes. The work runs in a child because a read that stalls
 * (a network or cloud-synced folder that never answers) holds a libuv worker thread, and a Node process cannot exit
 * while one is held: a timer in the same process would print its warning and then hang until the host killed the
 * hook and threw that output away. The child is killed instead, and this process holds nothing that keeps it alive.
 */
export function sessionStartWithin(args: string[], budgetMs = BUDGET_MS): Promise<SessionStartResult> {
  return new Promise((resolve) => {
    const fail = (why: string): SessionStartResult => ({ lines: [], warning: `chiron: the session-start summary ${why} (run chiron doctor)` });
    // stdin and stderr are not shared with the host: a child left behind must not hold the host's pipes open.
    const child = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "ignore"] });
    let out = "";
    child.stdout.setEncoding("utf8").on("data", (c: string) => (out += c));
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      child.stdout.destroy();
      child.unref();
      resolve(fail(`took longer than ${budgetMs} ms and was skipped`));
    }, budgetMs);
    child.on("error", (e) => { clearTimeout(timer); resolve(fail(`could not start (${e.message})`)); });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      try {
        const r = JSON.parse(out) as SessionStartResult;
        if (Array.isArray(r.lines)) return resolve(r);
      } catch { /* reported below */ }
      resolve(fail(`stopped without a result (${signal ?? `exit code ${code}`})`));
    });
  });
}
