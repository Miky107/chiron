import { compsOf, reviewTime, ts } from "./evidence.js";
import { studyDay, type StudyData, type Trial } from "./memory.js";

/** Deliberate-practice volume and the study streak (LEARNING_SCIENCE.md, "Volume and streak"). */
export interface Volume {
  /** Minutes of practice per competency, all time. */
  minutes: Record<string, number>;
  total_min: number;
  last_7_days_min: number;
  streak: { current: number; longest: number; last_day: string | null };
}

/** An attempt with no measured time counts at most this long (submitted minus started). */
const MAX_UNMEASURED_S = 2 * 3600;
const DAY_MS = 86_400_000;
const round1 = (n: number) => Math.round(n * 10) / 10;

/**
 * Minutes come from two sources, never both for the same work:
 *  - an ended session's minutes, split over the competencies tried in it in proportion to their trials;
 *  - work outside an ended session: measured seconds (an attempt's elapsed_s, or submitted minus started up to 2 hours;
 *    a review's latency_s).
 * The streak counts consecutive study days with any trial, attempt or ended session. It is alive when the last such
 * day is today or yesterday; it is a count of days kept, never a score.
 */
export function volume(d: StudyData, trials: Trial[], now: number): Volume {
  const minutes: Record<string, number> = {};
  const recent: Record<string, number> = {};
  const add = (c: string, min: number, t: number) => {
    if (!(min > 0)) return;
    minutes[c] = (minutes[c] ?? 0) + min;
    if (t > now - 7 * DAY_MS && t <= now) recent[c] = (recent[c] ?? 0) + min;
  };
  const ended = new Map((d.session_ends ?? []).map((e) => [e.session_id, e]));
  for (const [sid, e] of ended) {
    const per = new Map<string, Set<string>>();
    for (const t of trials) if (t.session === sid) per.set(t.competency, (per.get(t.competency) ?? new Set()).add(t.id));
    const n = [...per.values()].reduce((s, x) => s + x.size, 0);
    if (n) for (const [c, ids] of per) add(c, (e.minutes * ids.size) / n, ts(e.ended_at));
  }
  const acts = new Map(d.activities.map((a) => [a.id, a]));
  for (const a of d.attempts) {
    if (a.session_id && ended.has(a.session_id)) continue;
    const s = a.elapsed_s ?? (a.started_at ? Math.min(MAX_UNMEASURED_S, Math.max(0, (ts(a.submitted_at) - ts(a.started_at)) / 1000)) : 0);
    const comps = compsOf(acts.get(a.activity_id));
    for (const c of comps) add(c, s / 60 / Math.max(1, comps.length), ts(a.submitted_at));
  }
  for (const r of d.reviews) if (r.latency_s && !(r.session_id && ended.has(r.session_id))) add(r.competency, r.latency_s / 60, reviewTime(r));

  const days = new Set<string>([...trials.map((t) => t.day), ...d.attempts.map((a) => studyDay(ts(a.submitted_at), d.settings)), ...[...ended.values()].map((e) => studyDay(ts(e.ended_at), d.settings))]);
  const sorted = [...days].sort();
  const step = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);
  let longest = 0, run = 0;
  sorted.forEach((day, i) => { run = i > 0 && step(sorted[i - 1]!, day) === 1 ? run + 1 : 1; longest = Math.max(longest, run); });
  const lastDay = sorted[sorted.length - 1] ?? null;
  const today = studyDay(now, d.settings);
  const alive = lastDay !== null && step(lastDay, today) <= 1;
  const rounded = Object.fromEntries(Object.entries(minutes).map(([c, m]) => [c, round1(m)]));
  return {
    minutes: rounded,
    total_min: round1(Object.values(minutes).reduce((s, m) => s + m, 0)),
    last_7_days_min: round1(Object.values(recent).reduce((s, m) => s + m, 0)),
    streak: { current: alive ? run : 0, longest, last_day: lastDay },
  };
}
