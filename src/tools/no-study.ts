import { ChironError } from "../core/errors.js";
import { readRegistry, type Runtime } from "../storage/project.js";
import type { InvokeOpts } from "./common.js";

/**
 * "What do I study today?" with no study set up is a question with an answer, not a failure: the read tools that open
 * a conversation (chiron_resume, chiron_plan) say there is no study yet and what to offer, so the agent never stops at
 * "I found nothing". Any other error still surfaces as one.
 */
const NO_STUDY_CODES = new Set(["NO_PROJECT", "PROJECT_NOT_FOUND"]);

export interface NoStudy {
  status: "no_study";
  reason: string;
  message: string;
  offer: string;
  next_call: { tool: "chiron_project_init"; needs: string[] };
  registered?: { alias: string; root: string }[];
}

/** The answer for a learner without a study (pure). Registered projects, when any, are named so the learner can pick one. */
export function noStudy(reason: string, registered: { alias: string; root: string }[]): NoStudy {
  const pick = registered.length
    ? " If one of the registered projects is the study, ask which and call this tool again with its alias as project."
    : "";
  return {
    status: "no_study",
    reason,
    message: "No study is set up yet, so nothing is due and there is no plan for today.",
    offer: `Say so in one line and offer to create one: ask what they want to learn and which existing folder should hold it, then call chiron_project_init (the time zone is detected; never ask for it).${pick}`,
    next_call: { tool: "chiron_project_init", needs: ["project_root", "name", "objective"] },
    ...(registered.length ? { registered } : {}),
  };
}

/** Run a tool; when no study resolves, answer with noStudy (plus `extra`, e.g. what was not saved) instead of an error. */
export function orNoStudy<A>(run: (rt: Runtime, a: A, o: InvokeOpts) => Promise<unknown>, extra: Record<string, unknown> = {}) {
  return async (rt: Runtime, a: A, o: InvokeOpts): Promise<unknown> => {
    try {
      return await run(rt, a, o);
    } catch (e) {
      if (!(e instanceof ChironError) || !NO_STUDY_CODES.has(e.code)) throw e;
      const reg = await readRegistry(rt).catch(() => ({ projects: [] as { alias: string; root: string }[] }));
      return { ...noStudy(e.message, rt.servedRoots ? [] : reg.projects.map(({ alias, root }) => ({ alias, root }))), ...extra };
    }
  };
}
