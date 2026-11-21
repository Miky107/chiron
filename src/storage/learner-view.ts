import { causeCounts, CAUSE_ADVICE } from "../domain/causes.js";
import { difficultyTargets, paramsOf } from "../domain/difficulty.js";
import type { StudyData } from "../domain/memory.js";
import { volume } from "../domain/practice-volume.js";
import type { Derived } from "./memo.js";

/**
 * What the learner's own records add to a competency: the causes of misses, the difficulty target and the practice
 * volume. Everything here is derived from records (nothing is stored) and omitted when there is nothing to say.
 */
export function extrasByCompetency(d: StudyData, views: Derived, now: Date) {
  const causes = causeCounts(d);
  const targets = difficultyTargets(d, views.trials);
  const vol = volume(d, views.trials, now.getTime());
  const p = paramsOf(d.settings);
  /** One row's worth, for the summary view of a large project: only the dominant cause (the target is in the one-competency view and in resume). */
  const compact = (c: string) => {
    const k = causes.get(c)?.dominant;
    return k ? { dominant_cause: k } : {};
  };
  const full = (c: string) => {
    const k = causes.get(c);
    const t = targets.get(c);
    const m = vol.minutes[c];
    return {
      ...(k ? { error_causes: { counts: k.counts, total: k.total, ...(k.dominant ? { dominant: k.dominant, advice: CAUSE_ADVICE[k.dominant] } : {}) } } : {}),
      difficulty: { target: t?.target ?? p.start, runs: { successes: t?.successes ?? 0, failures: t?.failures ?? 0 } },
      ...(m !== undefined ? { practice_min: m } : {}),
    };
  };
  return { full, compact };
}

/** Practice volume and streak of the whole project. */
export function volumeOf(d: StudyData, views: Derived, now: Date) {
  const { minutes: _per, streak, ...rest } = volume(d, views.trials, now.getTime());
  return { ...rest, consecutive_days: { ...(streak.current ? { current: streak.current } : {}), longest: streak.longest, last_day: streak.last_day } };
}

/** Learner-supplied benchmarks (goals and competencies), listed as given; Chiron holds none of its own. */
export function standardsOf(d: StudyData) {
  return [
    ...(d.goals ?? []).filter((g) => g.standard).map((g) => ({ scope: "goal", id: g.id, title: g.title, benchmark: g.standard!.benchmark, ...(g.standard!.url ? { url: g.standard!.url } : {}) })),
    ...Object.entries(d.competencies).filter(([, c]) => c.standard).map(([id, c]) => ({ scope: "competency", id, benchmark: c.standard!.benchmark, ...(c.standard!.url ? { url: c.standard!.url } : {}) })),
  ];
}
