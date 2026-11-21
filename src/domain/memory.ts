import { compsOf, DAY, effective, reviewTime, ts, type Data } from "./evidence.js";
import { slowCap } from "./timing.js";
import { AGAIN, DEFAULT_MODEL, EASY, GOOD, HARD, nextIntervalDays, retrievability, review as fsrsReview, shortTermStability, type Fsrs, type Grade, type MemoryCore } from "./fsrs.js";
import type { ActivityClose, Assessment, Attempt, Goal, Hint, Item, Level, Review, Session, SessionEnd, Settings } from "./schema.js";

/** Everything the learning engine reads. The v2 kinds are optional so older callers keep working. */
export interface StudyData extends Data {
  items?: Item[];
  hints?: Hint[];
  goals?: Goal[];
  sessions?: Session[];
  session_ends?: SessionEnd[];
  activity_closes?: ActivityClose[];
  settings?: Partial<Settings> | undefined;
}

export const DEFAULT_RETENTION = 0.9;
/** Spacing between acquisition trials: another item in between, or this long. */
const ACQUIRE_GAP_MS = 2 * 60_000;
const ACQUIRE_TRIALS = 3;
/** A leech (§9.5): this many lapses, or two within LEECH_WINDOW_DAYS, since the last assessed re-teach. */
export const LEECH_LAPSES = 3;
export const LEECH_WINDOW_DAYS = 14;

// ───────── study days ─────────
const fmtCache = new Map<string, Intl.DateTimeFormat>();
/**
 * The learner's study day (YYYY-MM-DD) for an instant: the calendar date in `timezone` (UTC when unset, so
 * results never depend on the host) after shifting back by `day_starts_at`, so 01:00 belongs to the day before.
 */
export function studyDay(t: number, settings?: Partial<Settings>): string {
  const tz = settings?.timezone ?? "UTC";
  const [h, m] = (settings?.day_starts_at ?? "04:00").split(":").map(Number);
  let f = fmtCache.get(tz);
  if (!f) { f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }); fmtCache.set(tz, f); }
  return f.format(new Date(t - ((h ?? 4) * 60 + (m ?? 0)) * 60_000));
}

// ───────── goals ─────────
/** Goals in force: the latest revision of each chain, oldest first. */
export function currentGoals(goals: Goal[] = []): Goal[] {
  const replaced = new Set(goals.map((g) => g.supersedes).filter((x): x is string => !!x));
  return goals.filter((g) => !replaced.has(g.id));
}
export const activeGoals = (goals: Goal[] = []): Goal[] => currentGoals(goals).filter((g) => g.status === "active");

// ───────── trials ─────────
/** One observed retrieval of a memory unit: a review, or an assessed attempt. */
export interface Trial {
  /** The memory unit: a competency slug, or the id of an item with its own schedule. */
  unit: string;
  competency: string;
  t: number;
  day: string;
  /** Session id, or `day:<study day>` for work recorded outside a session. */
  session: string;
  source: "review" | "assessment";
  id: string;
  item_id?: string;
  activity_id?: string;
  grade: Grade;
  /** Recalled, or the work met the goal (even with help). */
  correct: boolean;
  /** No hint above rung 0 and no assistance. */
  unaided: boolean;
  /** May update stability: false for a same-day retry, and for item trials feeding their competency. */
  eligible: boolean;
  confidence?: number;
  full_problem: boolean;
  level?: Level;
  /** A planned self-explanation followed this review (§6); it never changes the grade. */
  elaboration?: "met" | "missed";
  /** Correct and unaided but over the time limit: graded at most Hard (domain/timing.ts). */
  slow?: boolean;
  /** Set by memoryStates: this trial was the first try of its study day for the unit. */
  counted?: boolean;
  /** Set by memoryStates on a counted trial a day or more after the last one: the recall the model predicted. */
  r_pred?: number;
  /** A near or far item, or a review flagged as a transfer probe (LEARNING_SCIENCE.md §11). Absent for plain practice. */
  transfer?: { distance: "same" | "near" | "far"; probe: boolean };
}

const transferOf = (distance: "same" | "near" | "far" = "same", probe = false): Pick<Trial, "transfer"> =>
  distance === "same" && !probe ? {} : { transfer: { distance, probe } };

/** FSRS grade of a review (§9.2). Easy only when the learner accepted it on a confident, unaided recall. */
export function reviewGrade(r: Pick<Review, "outcome" | "assistance" | "hint_rung" | "confidence_pct" | "easy_accepted"> & { over_time?: boolean | undefined }): Grade {
  if (r.outcome === "forgot" || r.hint_rung >= 3 || r.assistance === "generated") return AGAIN;
  if (r.outcome === "partial" || r.hint_rung >= 1 || r.assistance !== "none") return HARD;
  if (r.confidence_pct !== undefined && r.confidence_pct < 40) return HARD;
  if (r.easy_accepted && (r.confidence_pct ?? 100) >= 80) return slowCap(EASY, r.over_time);
  return slowCap(GOOD, r.over_time);
}

/** FSRS grade of an assessment for one competency, or undefined when it does not feed the scheduler. */
export function assessmentGrade(a: Assessment, rung: number, failed: boolean, over_time = false): Grade | undefined {
  if (a.outcome === "inconclusive") return undefined;
  if (a.outcome === "does_not_meet") return failed ? AGAIN : undefined;
  if (rung >= 3 || a.assistance === "generated") return AGAIN;
  if (a.outcome === "partially_meets" || rung >= 1 || a.assistance !== "none") return HARD;
  return slowCap(GOOD, over_time);
}

/**
 * Competencies a failed assessment lapses (bug 2): its `failed_competencies`, else those its misconceptions
 * name, else the only competency of a single-competency activity. Multi-competency work without attribution lapses none.
 */
export function failedCompetencies(a: Pick<Assessment, "failed_competencies" | "misconceptions">, comps: string[]): string[] {
  if (a.failed_competencies?.length) return a.failed_competencies.filter((c) => comps.includes(c));
  const named = [...new Set(a.misconceptions.map((m) => m.competency).filter((c): c is string => !!c && comps.includes(c)))];
  if (named.length) return named;
  return comps.length === 1 ? comps : [];
}

/** Every trial in time order. Superseded attempts are already excluded by the loader; superseded assessments here. */
export function trialsOf(d: StudyData): Trial[] {
  const settings = d.settings;
  const acts = new Map(d.activities.map((a) => [a.id, a]));
  const attempts = new Map<string, Attempt>(d.attempts.map((a) => [a.id, a]));
  const items = new Map((d.items ?? []).map((i) => [i.id, i]));
  const out: Trial[] = [];
  const base = (t: number, session: string | undefined) => { const day = studyDay(t, settings); return { t, day, session: session ?? `day:${day}` }; };

  for (const a of effective(d.assessments)) {
    const act = acts.get(a.activity_id);
    const comps = compsOf(act);
    if (!comps.length) continue;
    const cited = a.attempt_ids.map((id) => attempts.get(id)).filter((x): x is Attempt => !!x);
    const rung = Math.max(0, ...cited.map((x) => x.hint_max_rung));
    const over = cited.some((x) => x.over_time);
    const failed = new Set(a.outcome === "does_not_meet" ? failedCompetencies(a, comps) : []);
    const first = cited[0];
    const eligible = cited.length === 0 || cited.some((x) => x.first_try);
    const conf = first?.self_assessment?.confidence_pct;
    const item = first?.item_id;
    const transfer = transferOf(item ? items.get(item)?.transfer_distance : undefined);
    for (const c of comps) {
      const grade = assessmentGrade(a, rung, failed.has(c), over);
      if (grade === undefined) continue;
      out.push({
        unit: c, competency: c, ...base(ts(a.assessed_at), first?.session_id), source: "assessment", id: a.id, activity_id: a.activity_id,
        ...(item ? { item_id: item } : {}), grade, correct: a.outcome === "meets", unaided: rung === 0 && a.assistance === "none", eligible,
        ...(conf !== undefined ? { confidence: conf } : {}), full_problem: (act?.scaffold ?? "full_problem") === "full_problem",
        ...(a.level_demonstrated ? { level: a.level_demonstrated } : {}), ...transfer,
        ...(over && a.outcome === "meets" && rung === 0 && a.assistance === "none" ? { slow: true } : {}),
      });
    }
  }
  for (const r of d.reviews) {
    const t = reviewTime(r);
    const grade = reviewGrade(r);
    const slow = !!r.over_time && r.outcome === "recalled" && r.hint_rung === 0 && r.assistance === "none";
    const item = r.item_id ? items.get(r.item_id) : undefined;
    const common = {
      competency: r.competency, ...base(t, r.session_id), source: "review" as const, id: r.id, ...(r.activity_id ? { activity_id: r.activity_id } : {}),
      ...(r.item_id ? { item_id: r.item_id } : {}), grade, correct: r.outcome === "recalled" && grade !== AGAIN, unaided: r.hint_rung === 0 && r.assistance === "none",
      ...(r.confidence_pct !== undefined ? { confidence: r.confidence_pct } : {}), ...(r.elaboration ? { elaboration: r.elaboration } : {}), full_problem: (item?.scaffold ?? "full_problem") === "full_problem",
      ...transferOf(item?.transfer_distance, r.transfer_probe), ...(slow ? { slow } : {}),
    };
    if (item?.schedule === "own") {
      out.push({ ...common, unit: item.id, eligible: true });
      out.push({ ...common, unit: r.competency, eligible: false });
    } else out.push({ ...common, unit: r.competency, eligible: true });
  }
  return out.sort((a, b) => a.t - b.t || a.id.localeCompare(b.id));
}

// ───────── memory states ─────────
export type MemoryStatus = "not_started" | "learning" | "acquired" | "retained" | "durable";
export interface MemoryState {
  unit: string;
  competency: string;
  kind: "competency" | "item";
  status: MemoryStatus;
  /** Overlay: the latest first try was Again and no unaided success has followed. */
  lapsed: boolean;
  d?: number;
  s?: number;
  r_now?: number;
  due_at?: string;
  last_first_try_at?: string;
  acquired_at?: string;
  first_tries: number;
  lapses: number;
  /** Distinct study days after acquisition on which the unit was recalled. */
  relearn_days: number;
  retained: boolean;
  durable: boolean;
  /** Sessions in which the unit was failed and not yet recalled. */
  requeue_sessions: string[];
  desired_retention: number;
  /** The goal date shortened the interval. */
  deadline_capped: boolean;
  trials: number;
  /** Study days on which an unaided recall of a dependent strengthened this unit implicitly (FIRe, §9.7). Never a first try. */
  implicit_credits: number;
  /** A dependent was failed on a first try after this unit's last first try: check it by the next day (§9.7). */
  suspect_since?: string;
  /** A leech (§9.5): 3 lapses, or 2 within 14 days, since the last assessed re-teach. Its reviews pause until one. */
  leech_since?: string;
  /** Placed (§9.8): provisionally acquired because a dependent passed its diagnostic; set until the first check. */
  placed_at?: string;
}

/** `encompass`: weight of the implicit credit a dependent's recall gives each direct prerequisite (§9.7); 0 turns it off. */
export interface MemoryOpts { now: Date; model?: Fsrs; encompass?: number }
/** Default implicit-credit weight: half of a Good review's stability gain, halved again per credit since the last explicit first try. */
export const ENCOMPASS = 0.5;

interface Run {
  core?: MemoryCore & { r: number };
  lastFirst?: number;
  lastFirstDay?: string;
  days: Map<string, { failed: boolean; boosted: boolean }>;
  acquired?: number;
  acquiredDay?: string;
  lapsed: boolean;
  lapses: number;
  retained: boolean;
  relearn: Set<string>;
  lastSuccessDelay: number;
  firsts: number;
  trials: number;
  sessions: Map<string, { correct: number; lastT: number; lastIdx: number; failedPending: boolean }>;
  implicit: Set<string>;
  /** Implicit credits since the last explicit first try: each halves the next one. */
  implicitRun: number;
  suspect?: number;
  /** Lapse times since the last assessed re-teach, and when they made the unit a leech. */
  lapseTimes: number[];
  leech?: number;
  /** When a passed diagnostic on a dependent placed this unit (§9.8). */
  placed?: number;
}

/** Retention target for a unit: the highest among active goals that include it (default 0.9). */
function retentionFor(goals: Goal[], competency: string): number {
  const rs = goals.filter((g) => g.competencies.includes(competency)).map((g) => g.desired_retention);
  return rs.length ? Math.max(...rs) : DEFAULT_RETENTION;
}
/** Earliest future target date among active goals including the competency, as a timestamp. */
function targetFor(goals: Goal[], competency: string, after: number): number | undefined {
  const ds = goals.filter((g) => g.competencies.includes(competency) && g.target_date).map((g) => Date.parse(`${g.target_date}T00:00:00Z`)).filter((t) => t > after);
  return ds.length ? Math.min(...ds) : undefined;
}

/**
 * Replay every trial through FSRS with successive relearning (§9). Only the first eligible trial of a study day
 * updates stability; later same-day successes after a failure apply the short-term formula once. Marks each
 * trial's `counted`. Linear in the number of trials.
 */
export function memoryStates(d: StudyData, opts: MemoryOpts, trials: Trial[] = trialsOf(d)): Map<string, MemoryState> {
  const m = opts.model ?? DEFAULT_MODEL;
  const now = opts.now.getTime();
  const runs = new Map<string, Run>();
  const meta = new Map<string, { competency: string; kind: "competency" | "item" }>();
  const units = new Set<string>(Object.keys(d.competencies));
  for (const a of d.activities) for (const c of compsOf(a)) units.add(c);
  for (const u of units) meta.set(u, { competency: u, kind: "competency" });
  const newRun = (): Run => ({ days: new Map(), lapsed: false, lapses: 0, retained: false, relearn: new Set(), lastSuccessDelay: 0, firsts: 0, trials: 0, sessions: new Map(), implicit: new Set(), implicitRun: 0, lapseTimes: [] });
  const w = opts.encompass ?? ENCOMPASS;
  /**
   * FIRe (§9.7): a counted, unaided recall of a competency is a partial review of each acquired direct prerequisite. Its
   * stability moves `w` of the way to what a Good review then would give, without resetting its review clock or counting
   * as a first try; once per study day, halving with each credit since the prerequisite's last explicit first try.
   * A counted failure instead marks the prerequisites suspect, so they are checked by the next day.
   */
  const encompass = (tr: Trial) => {
    if (w <= 0 || tr.unit !== tr.competency || !tr.counted) return;
    const credit = tr.correct && tr.unaided && tr.grade >= GOOD;
    if (!credit && tr.grade !== AGAIN) return;
    for (const p of d.competencies[tr.unit]?.prerequisites ?? []) {
      const rp = runs.get(p);
      if (!rp?.core || rp.acquired === undefined || rp.lastFirst === undefined || rp.lastFirst >= tr.t) continue;
      if (!credit) { rp.suspect = tr.t; continue; }
      if (rp.lapsed || rp.lastFirstDay === tr.day || rp.implicit.has(tr.day)) continue;
      const full = fsrsReview(m, rp.core, (tr.t - rp.lastFirst) / DAY, GOOD);
      if (full.s > rp.core.s) rp.core = { ...rp.core, s: rp.core.s + w * 0.5 ** rp.implicitRun * (full.s - rp.core.s) };
      rp.implicit.add(tr.day);
      rp.implicitRun++;
    }
  };

  /**
   * Placement (§9.8): an unaided, met, full-problem diagnostic places every ancestor of the unit that has no trials
   * yet. A placed unit is provisionally acquired with a fresh Good memory, and its first check falls due the next day.
   */
  const diagnostics = new Set(d.activities.filter((a) => a.role === "diagnostic").map((a) => a.id));
  const place = (tr: Trial) => {
    const seen = new Set<string>();
    const stack = [...(d.competencies[tr.unit]?.prerequisites ?? [])];
    while (stack.length) {
      const p = stack.pop()!;
      if (seen.has(p)) continue;
      seen.add(p);
      stack.push(...(d.competencies[p]?.prerequisites ?? []));
      if (runs.has(p)) continue;
      runs.set(p, { ...newRun(), core: fsrsReview(m, undefined, 0, GOOD), lastFirst: tr.t, lastFirstDay: tr.day, acquired: tr.t, acquiredDay: tr.day, placed: tr.t });
    }
  };

  const lapse = (run: Run, t: number) => {
    run.lapseTimes.push(t);
    const n = run.lapseTimes.length;
    if (run.leech === undefined && (n >= LEECH_LAPSES || (n >= 2 && t - run.lapseTimes[n - 2]! <= LEECH_WINDOW_DAYS * DAY))) run.leech = t;
  };

  trials.forEach((tr, idx) => {
    if (!meta.has(tr.unit)) meta.set(tr.unit, { competency: tr.competency, kind: tr.unit === tr.competency ? "competency" : "item" });
    let run = runs.get(tr.unit);
    // A placed unit failed on its first check was not known after all: it starts over as new, with no lapse.
    if (run?.placed !== undefined && run.firsts === 0 && tr.eligible && !tr.correct) run = undefined;
    if (!run) { run = newRun(); runs.set(tr.unit, run); }
    run.trials++;
    const day = run.days.get(tr.day);
    tr.counted = tr.eligible && !day;
    delete tr.r_pred;
    if (!day) run.days.set(tr.day, { failed: false, boosted: false });
    const today = run.days.get(tr.day)!;
    if (tr.counted) {
      const elapsed = run.lastFirst === undefined ? 0 : Math.max(0, (tr.t - run.lastFirst) / DAY);
      if (run.core && elapsed >= 1) tr.r_pred = retrievability(m, elapsed, run.core.s);
      run.core = fsrsReview(m, run.core, elapsed, tr.grade);
      run.firsts++;
      if (tr.grade === AGAIN) { today.failed = true; if (run.acquired !== undefined) { run.lapses++; run.lapsed = true; lapse(run, tr.t); } }
      else if (!tr.correct) today.failed = true;
      if (tr.correct && tr.unaided) {
        run.lapsed = false;
        run.lastSuccessDelay = elapsed;
        if (run.acquired !== undefined && tr.t - run.acquired >= DAY) run.retained = true;
      }
      run.lastFirst = tr.t;
      run.lastFirstDay = tr.day;
      run.implicitRun = 0;
    } else if (tr.correct && today.failed && !today.boosted && run.core) {
      run.core = { ...run.core, s: shortTermStability(m, run.core.s, tr.grade) };
      today.boosted = true;
    } else if (!tr.correct) today.failed = true;

    // Relearning: a recall on a later study day than acquisition.
    if (tr.correct && run.acquiredDay !== undefined && tr.day !== run.acquiredDay) run.relearn.add(tr.day);
    // Requeue: the last trial of the unit in this session failed.
    const ses = run.sessions.get(tr.session) ?? { correct: 0, lastT: -Infinity, lastIdx: -Infinity, failedPending: false };
    ses.failedPending = !tr.correct;
    // Acquisition: 3 spaced correct trials in one session, or an unaided full-problem meets.
    if (run.acquired === undefined) {
      const spaced = tr.t - ses.lastT >= ACQUIRE_GAP_MS || trials.slice(Math.max(0, ses.lastIdx + 1), idx).some((o) => o.session === tr.session && o.unit !== tr.unit);
      if (tr.correct && (ses.correct === 0 || spaced)) { ses.correct++; ses.lastT = tr.t; ses.lastIdx = idx; }
      const byAssessment = tr.source === "assessment" && tr.counted && tr.correct && tr.unaided && tr.full_problem && tr.grade >= GOOD;
      if (byAssessment || ses.correct >= ACQUIRE_TRIALS) { run.acquired = tr.t; run.acquiredDay = tr.day; }
      if (byAssessment && tr.unit === tr.competency && tr.activity_id && diagnostics.has(tr.activity_id)) place(tr);
    }
    run.sessions.set(tr.session, ses);
    // A re-teach is assessed: a met assessment after the unit became a leech clears it and restarts the lapse count.
    if (run.leech !== undefined && tr.source === "assessment" && tr.correct && tr.t > run.leech) { delete run.leech; run.lapseTimes = []; }
    encompass(tr);
  });

  const goals = activeGoals(d.goals);
  const out = new Map<string, MemoryState>();
  for (const [unit, mt] of meta) {
    const run = runs.get(unit) ?? newRun();
    const r = retentionFor(goals, mt.competency);
    const st: MemoryState = {
      unit, competency: mt.competency, kind: mt.kind, status: "not_started", lapsed: run.lapsed, first_tries: run.firsts, lapses: run.lapses,
      relearn_days: run.relearn.size, retained: false, durable: false, requeue_sessions: [...run.sessions].filter(([, s]) => s.failedPending).map(([k]) => k),
      desired_retention: r, deadline_capped: false, trials: run.trials, implicit_credits: run.implicit.size,
    };
    if (run.trials) st.status = "learning";
    if (run.leech !== undefined) st.leech_since = new Date(run.leech).toISOString();
    if (run.core && run.lastFirst !== undefined) {
      st.d = run.core.d;
      st.s = run.core.s;
      st.r_now = retrievability(m, Math.max(0, (now - run.lastFirst) / DAY), run.core.s);
      st.last_first_try_at = new Date(run.lastFirst).toISOString();
    }
    if (run.acquired !== undefined && run.core && run.lastFirst !== undefined) {
      st.acquired_at = new Date(run.acquired).toISOString();
      st.retained = run.retained;
      st.durable = run.retained && run.relearn.size >= 3 && run.lastSuccessDelay >= 7;
      st.status = st.durable ? "durable" : st.retained ? "retained" : "acquired";
      const target = targetFor(goals, mt.competency, run.lastFirst);
      const cap = target !== undefined ? Math.max(1, Math.round((0.2 * (target - run.lastFirst)) / DAY)) : undefined;
      const days = nextIntervalDays(m, run.core.s, r, `${unit}:${run.lastFirst}`, cap);
      let due = Math.max(run.lastFirst + days * DAY, run.acquired + DAY);
      if (target !== undefined && due > target - 2 * DAY) {
        due = Math.max(run.lastFirst + DAY, Math.min(due, target - 2 * DAY));
        st.deadline_capped = true;
      } else if (cap !== undefined && days === cap) st.deadline_capped = true;
      if (run.suspect !== undefined && run.suspect > run.lastFirst) {
        due = Math.min(due, Math.max(run.suspect + DAY, run.acquired + DAY));
        st.suspect_since = new Date(run.suspect).toISOString();
      }
      if (run.placed !== undefined && run.firsts === 0) { due = run.placed + DAY; st.placed_at = new Date(run.placed).toISOString(); }
      st.due_at = new Date(due).toISOString();
    }
    out.set(unit, st);
  }
  return out;
}

/**
 * The same states seen at another moment. Only `r_now` depends on the clock in `memoryStates`, so this equals
 * `memoryStates(d, { now, model }, trials)` without replaying the trials. New state objects; the input is untouched.
 */
export function statesAt(states: ReadonlyMap<string, MemoryState>, now: Date, model: Fsrs = DEFAULT_MODEL): Map<string, MemoryState> {
  const out = new Map<string, MemoryState>();
  for (const [unit, s] of states) {
    const last = s.last_first_try_at !== undefined ? Date.parse(s.last_first_try_at) : undefined;
    out.set(unit, last !== undefined && s.s !== undefined ? { ...s, r_now: retrievability(model, Math.max(0, (now.getTime() - last) / DAY), s.s) } : { ...s });
  }
  return out;
}

export type BandState = "low" | "in_band" | "high" | "unknown";
export interface Band { first_try_success: number | null; n: number; target: number; state: BandState }
/** Lower bound of the Wilson score interval (z = 1, about 84% one-sided) for `k` successes in `n`. */
export const wilsonLow = (k: number, n: number, z = 1): number => {
  const p = k / n, z2 = z * z;
  return (p + z2 / (2 * n) - z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / (1 + z2 / n);
};
/**
 * First-try success rate over the last `n` counted trials (the success band, §7.6), centred on the retention target:
 * a scheduler aiming at retention r produces about r success, so that is in band. `high` needs at least 20 first tries,
 * a rate above r + 0.05 and a Wilson lower bound above r; `low` is below r − 0.15 (from 5 first tries).
 */
export function band(trials: Trial[], target = DEFAULT_RETENTION, n = 20): Band {
  const firsts = trials.filter((t) => t.counted && t.unit === t.competency).slice(-n);
  const k = firsts.filter((t) => t.correct).length;
  if (firsts.length < 5) return { first_try_success: firsts.length ? k / firsts.length : null, n: firsts.length, target, state: "unknown" };
  const rate = k / firsts.length;
  const high = firsts.length >= 20 && rate > target + 0.05 && wilsonLow(k, firsts.length) > target;
  return { first_try_success: Math.round(rate * 100) / 100, n: firsts.length, target, state: rate < target - 0.15 ? "low" : high ? "high" : "in_band" };
}
/** The retention target the band is centred on: the highest among the given goals (default 0.9). */
export const bandTarget = (goals: Goal[]): number => (goals.length ? Math.max(...goals.map((g) => g.desired_retention)) : DEFAULT_RETENTION);

/** The due units at `now`, most urgent first. */
export function dueUnits(states: Map<string, MemoryState>, now: Date): MemoryState[] {
  return [...states.values()].filter((s) => s.due_at && Date.parse(s.due_at) <= now.getTime()).sort((a, b) => (a.r_now ?? 1) - (b.r_now ?? 1) || a.unit.localeCompare(b.unit));
}
