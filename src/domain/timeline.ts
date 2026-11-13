import { DAY, HIGH_CONFIDENCE } from "./evidence.js";
import { rated } from "./calibration.js";
import { activeGoals, memoryStates, studyDay, type MemoryState, type StudyData, type Trial } from "./memory.js";

// Honest progress over time (LEARNING_SCIENCE.md §15, design §14.1). Facts against the learner's own past only:
// no streaks, no points, no "days in a row", missed days never counted against anyone. Every rate carries its
// sample size, and below MIN_N it is reported as a count instead.

export const MIN_N = 5;
/** A rate with its sample size; `rate` is null below MIN_N so nobody reads 1/2 as "50%". */
export interface Ratio { k: number; n: number; rate: number | null; text: string }
export function ratio(k: number, n: number): Ratio {
  const rate = n >= MIN_N ? Math.round((k / n) * 100) / 100 : null;
  return { k, n, rate, text: n === 0 ? "none yet" : rate === null ? `${k} of ${n}` : `${Math.round(rate * 100)}% (${k}/${n})` };
}

export interface Window {
  from: string;
  to: string;
  sessions: number;
  minutes: number;
  planned_minutes: number;
  /** The days adherence is measured against: a goal's `study_days`, else the weekdays practised in at least
   *  2 of the 4 weeks before the window. Null when no goal names them and there are under 2 weeks of history. */
  study_days: { days: string[]; source: "goal" | "inferred" } | null;
  /** Study days on which the learner practised at least once. Null when `study_days` is null. */
  study_day_adherence: Ratio | null;
  /** First tries after a gap of at least a day that were recalled or met the goal. */
  first_try_retention: Ratio;
  newly_retained: string[];
  newly_durable: string[];
  lapsed: string[];
  transfer_passed: number;
  /** Sessions where the learner produced under half of the content (§8.5 of the design: passive_dominant). */
  passive_dominant_sessions: number;
  /** One plain sentence when at least 10 confident first tries were rated; otherwise null. */
  calibration: string | null;
}

const RANK: Record<MemoryState["status"], number> = { not_started: 0, learning: 1, acquired: 2, retained: 3, durable: 4 };
const WEEKDAY = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;

export function statesAt(d: StudyData, trials: Trial[], t: number): Map<string, MemoryState> {
  // memoryStates sets `counted` on the trials it replays; replay copies so the caller's trials stay intact.
  return memoryStates(d, { now: new Date(t) }, trials.filter((x) => x.t <= t).map((x) => ({ ...x })));
}

const byWeekday = (days: Iterable<string>) => [...new Set(days)].sort((a, b) => WEEKDAY.indexOf(a as never) - WEEKDAY.indexOf(b as never));
function goalDays(goals: ReturnType<typeof activeGoals>): Window["study_days"] {
  const days = goals.flatMap((g) => g.study_days ?? []);
  return days.length ? { days: byWeekday(days), source: "goal" } : null;
}
/** The learner's own habit: weekdays practised in at least 2 of the 4 weeks before `from`, given 2+ weeks of history. */
function inferredDays(trials: Trial[], from: number): Window["study_days"] {
  const past = trials.filter((t) => t.t <= from && t.t > from - 28 * DAY);
  if (!past.length || from - Math.min(...trials.map((t) => t.t)) < 14 * DAY) return null;
  const weeks = new Map<string, Set<number>>();
  for (const t of past) {
    const wd = WEEKDAY[new Date(t.t).getUTCDay()]!;
    weeks.set(wd, (weeks.get(wd) ?? new Set()).add(Math.floor((from - t.t) / (7 * DAY))));
  }
  const days = [...weeks].filter(([, w]) => w.size >= 2).map(([wd]) => wd);
  return days.length ? { days: byWeekday(days), source: "inferred" } : null;
}

function windowOf(d: StudyData, trials: Trial[], from: number, to: number): Window {
  const inW = (t: number) => t > from && t <= to;
  const comps = (m: Map<string, MemoryState>) => new Map([...m.values()].filter((s) => s.kind === "competency").map((s) => [s.unit, s]));
  const before = comps(statesAt(d, trials, from));
  const after = comps(statesAt(d, trials, to));
  const reached = (rank: number) => [...after.values()].filter((s) => RANK[s.status] >= rank && RANK[before.get(s.unit)?.status ?? "not_started"] < rank).map((s) => s.unit).sort();
  const sessions = (d.sessions ?? []).filter((s) => inW(Date.parse(s.started_at)));
  const ends = new Map((d.session_ends ?? []).map((e) => [e.session_id, e]));
  const ended = sessions.map((s) => ends.get(s.id)).filter((e) => e !== undefined);

  // First tries in the window, each with the gap since the previous trial of the same unit.
  const counted = new Set(trials.filter((t) => t.counted).map((t) => t.id + t.unit));
  const lastSeen = new Map<string, number>();
  const gapped: Trial[] = [];
  for (const t of trials) {
    const prev = lastSeen.get(t.unit);
    if (inW(t.t) && counted.has(t.id + t.unit) && prev !== undefined && t.t - prev >= DAY) gapped.push(t);
    lastSeen.set(t.unit, t.t);
  }

  const goals = activeGoals(d.goals);
  const studyDays = goalDays(goals) ?? inferredDays(trials, from);
  const planned = new Set(studyDays?.days ?? []);
  let adherence: Ratio | null = null;
  if (planned.size) {
    const practised = new Set(trials.filter((t) => inW(t.t)).map((t) => t.day));
    let n = 0, k = 0;
    for (let t = to; t > from; t -= DAY) {
      if (!planned.has(WEEKDAY[new Date(t).getUTCDay()]!)) continue;
      n++;
      if (practised.has(studyDay(t, d.settings))) k++;
    }
    adherence = ratio(k, n);
  }

  const items = new Map((d.items ?? []).map((i) => [i.id, i]));
  const transfer = trials.filter((t) => inW(t.t) && t.correct && t.item_id && (items.get(t.item_id)?.transfer_distance ?? "same") !== "same").length;
  const sure = rated(trials).filter((t) => inW(t.t) && t.confidence! >= HIGH_CONFIDENCE);
  const right = sure.filter((t) => t.correct).length;

  return {
    from: new Date(from).toISOString(), to: new Date(to).toISOString(),
    sessions: sessions.length,
    minutes: Math.round(ended.reduce((s, e) => s + e.minutes, 0)),
    planned_minutes: sessions.reduce((s, x) => s + (x.planned_min ?? 0), 0),
    study_days: studyDays,
    study_day_adherence: adherence,
    first_try_retention: ratio(gapped.filter((t) => t.correct).length, gapped.length),
    newly_retained: reached(RANK.retained), newly_durable: reached(RANK.durable),
    lapsed: [...after.values()].filter((s) => s.lapsed && !before.get(s.unit)?.lapsed).map((s) => s.unit).sort(),
    transfer_passed: transfer,
    passive_dominant_sessions: ended.filter((e) => e.learner_share !== undefined && e.learner_share < 0.5).length,
    calibration: sure.length >= 10 ? `When you were confident (${HIGH_CONFIDENCE}% or more), you were right ${Math.round((right / sure.length) * 100)}% of the time (${sure.length} items).` : null,
  };
}

/** A goal's competencies counted by memory status, and the days left to its target date. */
export function goalStatus(g: ReturnType<typeof activeGoals>[number], states: Map<string, MemoryState>, end: number) {
  const counts: Record<string, number> = {};
  // Placed units (§9.8) are counted apart: a diagnostic inferred them, nothing has checked them yet.
  const placed = g.competencies.filter((c) => states.get(c)?.placed_at).sort();
  for (const c of g.competencies) { const s = placed.includes(c) ? "placed" : states.get(c)?.status ?? "not_started"; counts[s] = (counts[s] ?? 0) + 1; }
  const days = g.target_date ? Math.ceil((Date.parse(`${g.target_date}T00:00:00Z`) - end) / DAY) : null;
  return { id: g.id, title: g.title, competencies: g.competencies.length, by_status: counts, placed, target_date: g.target_date ?? null, days_left: days };
}

const versus = (x: number) => (x === 0 ? "same as last week" : `${x > 0 ? "+" : ""}${x} vs last week`);

/** One factual sentence comparing the latest window with the one before. */
function deltaSentence(cur: Window, prev: Window | undefined, label: string): string {
  const parts: string[] = [];
  const delta = (a: number, b: number | undefined) => (b === undefined ? "" : ` (${versus(a - b)})`);
  parts.push(`${cur.newly_retained.length} competenc${cur.newly_retained.length === 1 ? "y" : "ies"} retained${delta(cur.newly_retained.length, prev?.newly_retained.length)}`);
  if (cur.lapsed.length) parts.push(`${cur.lapsed.length} lapsed (${cur.lapsed.join(", ")})`);
  if (cur.first_try_retention.n) parts.push(`first-try retention ${cur.first_try_retention.text}`);
  if (cur.study_day_adherence) parts.push(`study days kept ${cur.study_day_adherence.k}/${cur.study_day_adherence.n}`);
  parts.push(`${cur.sessions} session${cur.sessions === 1 ? "" : "s"}, ${cur.minutes} min${delta(cur.minutes, prev?.minutes)}`);
  return `${label}: ${parts.join(", ")}.`;
}

/** Weekly windows, newest first, plus goal status and a delta sentence against the previous window. */
export function timeline(d: StudyData, trials: Trial[], states: Map<string, MemoryState>, now: Date, weeks = 1) {
  const end = now.getTime();
  // One extra window so the newest always has something to compare with.
  const windows = Array.from({ length: weeks + 1 }, (_, i) => windowOf(d, trials, end - (i + 1) * 7 * DAY, end - i * 7 * DAY));
  const shown = windows.slice(0, weeks);
  const goals = activeGoals(d.goals).map((g) => goalStatus(g, states, end));
  return {
    weeks: shown,
    summary: deltaSentence(windows[0]!, windows[1], "Last 7 days"),
    goals,
    rules: "Compared only with your own past. Missed days are not counted against you. Rates show their sample size; under 5 tries they are counts.",
  };
}
