import { DAY } from "./evidence.js";
import { studyDay, type band } from "./memory.js";
import { CLOSING_MIN, coverageNote, examWindowCap, NEW_MIN, OPENING_MIN, PART1_MIN, REVIEW_MIN, startedUnits, type Coverage, type Ctx, type Day, type Deferred, type Entry, type Plan } from "./plan-core.js";

const WEEKDAY = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
/** Follow-up retrievals of a unit introduced in the forecast, in days after it: spaced acquisition, then the first intervals. */
const FOLLOW_UPS = [1, 3, 7, 21];
const PART2_MIN = NEW_MIN - PART1_MIN;
/** The largest budget increase the coverage forecast tries before saying no budget reaches the target. */
const MAX_EXTRA = 120;
const MAX_DAYS = 180;

interface Sim { days: Day[]; introduced: Set<string>; blocked: string[]; gated: boolean; started: number; windowCap: number }

/**
 * Simulate `n` days forward (§7.8): due reviews land on study days, new material fills what is left (split in two when
 * only 6 to 11 minutes are free), never in the last 2 days before the target and never past the coverage gate.
 */
function simulate(c: Ctx, list: Entry[], deferred: Deferred[], budget: number, b: ReturnType<typeof band>, n: number): Sim {
  const studyDays = new Set<string>(c.goals.flatMap((g) => g.study_days ?? []));
  // Weekdays of the learner's study day (settings.timezone), not of UTC.
  const isStudy = (t: number) => !studyDays.size || studyDays.has(WEEKDAY[new Date(`${studyDay(t, c.d.settings)}T00:00:00Z`).getUTCDay()]!);
  const queue = list.filter((e) => e.rule === "new" || e.rule === "prerequisite").map((e) => ({ rule: e.rule, target: e.target }));
  // A unit blocked only by prerequisites becomes available the day after its last prerequisite is introduced in the
  // forecast (or tomorrow, for one being drilled today), so a chain of prerequisites still fills the week.
  let blocked = deferred.filter((x) => x.rule === "new" && x.deferred_reason === "blocked").map((x) => x.target);
  const learned = new Set<string>([...c.states.entries()].filter(([, s]) => s.status !== "not_started").map(([k]) => k));
  const introduced = new Set<string>();
  const unblock = () => {
    const ready = blocked.filter((k) => (c.comps[k]?.prerequisites ?? []).every((p) => learned.has(p)));
    blocked = blocked.filter((k) => !ready.includes(k));
    for (const k of ready) queue.push({ rule: c.scope.has(k) ? "new" : "prerequisite", target: k });
  };
  // The coverage gate of today() (§7.2), carried forward: each forecast new unit is one more started unit the
  // two days before the target date must retrieve. Prerequisites outside the goal scope are not counted, as in today().
  let started = startedUnits(c);
  const windowCap = examWindowCap(budget);
  let gated = false;
  const dueAt = [...c.states.values()].filter((s) => s.due_at).map((s) => Date.parse(s.due_at!));
  const followUps = new Map<number, number>();
  let part2: string[] = [];
  const days: Day[] = [];
  let carry = list.filter((e) => e.rule !== "new" && e.rule !== "prerequisite").length;
  for (let i = 0; i < n; i++) {
    const t = c.now.getTime() + i * DAY;
    const study = isStudy(t);
    carry += (i === 0 ? 0 : dueAt.filter((x) => x > c.now.getTime() + (i - 1) * DAY && x <= t).length) + (followUps.get(i) ?? 0);
    const day: Day = { date: studyDay(t, c.d.settings), study_day: study, est_min: 0, reviews: 0, new: [], reason: "not one of the goal's study days: nothing planned" };
    const why: string[] = [];
    const done: string[] = [];
    if (i > 0) unblock();
    if (study) {
      day.reviews = Math.min(carry, Math.floor((budget - CLOSING_MIN) / REVIEW_MIN));
      carry -= day.reviews;
      day.est_min = day.reviews * REVIEW_MIN + CLOSING_MIN;
      why.push(day.reviews ? `${day.reviews} review(s) due by then${carry ? `, ${carry} more carried over the budget` : ""}` : "no reviews due");
      const waiting = part2;
      part2 = [];
      for (const k of waiting) {
        if (day.est_min + PART2_MIN > budget) { part2.push(k); continue; }
        day.est_min += PART2_MIN;
        done.push(k);
      }
      if (done.length) why.push(`part 2 of ${done.join(", ")}: a completion problem (${PART2_MIN} min)`);
      const nearTarget = c.target !== undefined && c.target - t <= 2 * DAY && c.target > t;
      if (nearTarget) { day.note = "retrieval only: the target date is close"; why.push("no new material: the target date is within two days"); }
      else if (b.state === "low") why.push("no new material: first-try success is below the band (the retention target minus 15 points)");
      else {
        const beforeTarget = c.target !== undefined && t < c.target;
        const open = () => budget - day.est_min - (day.new.length ? 0 : OPENING_MIN);
        while (queue.length && open() >= PART1_MIN) {
          const next = queue[0]!;
          if (next.rule === "new" && beforeTarget && started + 1 > windowCap) { gated = true; break; }
          queue.shift();
          if (next.rule === "new") started++;
          const split = open() < NEW_MIN;
          day.est_min += (split ? PART1_MIN : NEW_MIN) + (day.new.length ? 0 : OPENING_MIN);
          day.new.push(split ? `${next.target} (part 1)` : next.target);
          introduced.add(next.target);
          if (split) part2.push(next.target);
          else done.push(next.target);
          for (const f of FOLLOW_UPS) followUps.set(i + f, (followUps.get(i + f) ?? 0) + 1);
        }
        if (day.new.length) why.push(`new: ${day.new.join(", ")} (next in prerequisite and importance order, ${NEW_MIN} min each, or ${PART1_MIN} for a part 1, fit in the ${budget} min budget)`);
        else if (queue.length) why.push(gated ? "no new material: the two days before the target date cannot retrieve another started unit" : `no new material: not even part 1 of the next unit (${PART1_MIN} min) fits after the reviews`);
        else if (blocked.length) why.push("no new material: the rest waits for prerequisites");
      }
      day.reason = why.join("; ");
    }
    days.push(day);
    for (const k of done) learned.add(k);
  }
  return { days, introduced, blocked, gated, started, windowCap };
}

const NOTE = "forecast: assumes every review succeeds, each new unit is learned the day it is introduced (or the day its part 2 is done) and comes back for review 1, 3, 7 and 21 days later; the real plan is recomputed each day";

/** A forecast, not a commitment (§7.8). */
export function week(c: Ctx, list: Entry[], deferred: Deferred[], budget: number, b: ReturnType<typeof band>): Omit<Plan, "deferred"> {
  const s = simulate(c, list, deferred, budget, b, 7);
  const est = s.days.reduce((x, d) => x + d.est_min, 0);
  const notes = [NOTE];
  if (s.blocked.length) notes.push(`${s.blocked.length} unit(s) still wait for prerequisites at the end of the week: ${s.blocked.slice(0, 5).join(", ")}`);
  if (s.gated) notes.push(coverageNote(s.started, budget, s.windowCap));
  const cov = coverage(c, list, deferred, budget, b);
  if (cov) notes.push(cov.note);
  return { now: c.now.toISOString(), horizon: "week", budget_min: budget, est_min: est, blocks: [], days: s.days, band: b, notes, ...(cov ? { coverage: cov } : {}) };
}

/**
 * Coverage forecast (§7.3): simulate up to the nearest target date and list the goal competencies it never introduces,
 * with the smallest daily budget increase that would introduce them all. Undefined without a target date or when all fit.
 */
export function coverage(c: Ctx, list: Entry[], deferred: Deferred[], budget: number, b: ReturnType<typeof band>): Coverage | undefined {
  if (c.target === undefined) return undefined;
  const n = Math.min(MAX_DAYS, Math.ceil((c.target - c.now.getTime()) / DAY));
  const missing = (s: Sim) => [...c.scope].filter((k) => (c.states.get(k)?.status ?? "not_started") === "not_started" && !s.introduced.has(k)).sort();
  const s = simulate(c, list, deferred, budget, b, n);
  const out = missing(s);
  if (!out.length) return undefined;
  const target_date = new Date(c.target).toISOString().slice(0, 10);
  const blockedSet = new Set(s.blocked);
  const reason = (k: string) => b.state === "low" ? "new material pauses while first-try success is below the band"
    : blockedSet.has(k) ? "its prerequisites are not introduced in time"
    : s.gated ? "the two days before the target date cannot retrieve another started unit"
    : `no room for it in ${budget} min/day after the reviews`;
  // The smallest extra that introduces them all: more minutes never introduce fewer units, so a binary search suffices.
  const fits = (x: number) => !missing(simulate(c, list, deferred, budget + x, b, n)).length;
  let extra: number | null = null;
  if (b.state !== "low" && fits(MAX_EXTRA)) {
    let lo = 0, hi = MAX_EXTRA;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (fits(mid)) hi = mid; else lo = mid; }
    extra = hi;
  }
  const names = out.length > 5 ? `${out.slice(0, 5).join(", ")} and ${out.length - 5} more` : out.join(", ");
  const fix = extra !== null ? `+${extra} min/day, a later target date, or drop ${out.length === 1 ? "it" : "them"} from the goal`
    : b.state === "low" ? "first consolidate what is started; new material resumes when first-try success recovers"
    : `no budget up to +${MAX_EXTRA} min/day reaches ${out.length === 1 ? "it" : "them"}: move the target date or drop ${out.length === 1 ? "it" : "them"} from the goal`;
  return {
    target_date, budget_min: budget, at_risk: out.map((k) => ({ competency: k, reason: reason(k) })), extra_min_per_day: extra,
    note: `at risk: ${names} not reached by ${target_date} at ${budget} min/day; ${fix}`,
  };
}
