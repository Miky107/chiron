import { pendingFollowups } from "./calibration.js";
import { compsOf, DAY, effective } from "./evidence.js";
import { confusableGroups, interleave } from "./interleave.js";
import { activeGoals, band, bandTarget, memoryStates, studyDay, trialsOf, type MemoryState, type StudyData, type Trial } from "./memory.js";
import { progress, type CompetencyProgress } from "./progress.js";
import { ITEM_MINUTES, type Competency, type Goal, type Item } from "./schema.js";

/** Candidate rules in priority order (§7.2). */
export const RULES = ["requeue", "hypercorrect", "due_review", "open_activity", "drill", "prerequisite", "ladder", "new", "prequestion", "free_recall"] as const;
export type Rule = (typeof RULES)[number];
export type Horizon = "next" | "today" | "week";
export type DeferReason = "budget" | "band" | "backlog" | "blocked" | "stale";

export interface Entry { rule: Rule; target: string; item_id?: string; activity_id?: string; prompt_preview?: string; est_min: number; reason: string; evidence: string[]; method_id_step?: boolean }
/** reason says why it waits; step is what to do when it is taken up. */
export interface Deferred { rule: Rule; target: string; activity_id?: string; deferred_reason: DeferReason; reason: string; step?: string }
export interface Block { kind: string; entries: Entry[]; mode?: "interleaved" | "blocked"; note?: string }
export interface Day { date: string; study_day: boolean; est_min: number; reviews: number; new: string[]; reason: string; note?: string }
export interface Plan {
  now: string; horizon: Horizon; budget_min: number; est_min: number; blocks: Block[]; deferred: Deferred[]; days?: Day[];
  band: ReturnType<typeof band>; notes: string[];
}
export interface PlanOpts { now: Date; horizon: Horizon; goal_id?: string | undefined; budget_min?: number | undefined; session_id?: string | undefined }
/** Views already derived from the same data at the same `now` (a memo, §15.2). The plan is identical with or without them. */
export interface Precomputed { trials: Trial[]; states: Map<string, MemoryState>; progress: CompetencyProgress[] }

const WEIGHT: Record<Competency["importance"], number> = { core: 1, supporting: 0.7, optional: 0.4 };
const DEFAULT_BUDGET = 20;
const OPENING_MIN = 2;
const CLOSING_MIN = 3;
const NEW_MIN = 12;
const ACTIVITY_MIN = 20;
const LADDER_MIN = 15;
/** Minutes per review, shared with resume so both quote the same estimate. */
export const REVIEW_MIN = 2;
const round1 = (x: number) => Math.round(x * 10) / 10;

interface Ctx {
  d: StudyData; now: Date; today: string; states: Map<string, MemoryState>; trials: Trial[]; prog: Map<string, CompetencyProgress>;
  goals: Goal[]; scope: Set<string>; items: Item[]; comps: Record<string, Competency>; target?: number | undefined;
}

/** The item to put in front of the learner for a unit: vetted first, least recently tried, never `avoid`. */
function pickItem(c: Ctx, competency: string, avoid?: string, family?: string): Item | undefined {
  const last = new Map<string, number>();
  for (const t of c.trials) if (t.item_id) last.set(t.item_id, t.t);
  const pool = c.items.filter((i) => i.competency === competency && !i.retired && i.id !== avoid && i.kind !== "prequestion");
  const pref = family ? pool.filter((i) => i.family === family) : [];
  return (pref.length ? pref : pool).sort((a, b) => Number(b.vetted) - Number(a.vetted) || (last.get(a.id) ?? 0) - (last.get(b.id) ?? 0) || a.id.localeCompare(b.id))[0];
}
const minutes = (i: Item | undefined, fallback: number) => (i ? (i.est_minutes ?? ITEM_MINUTES[i.kind]) : fallback);
const withItem = (e: Omit<Entry, "est_min">, i: Item | undefined, fallback: number): Entry =>
  ({ ...e, ...(i ? { item_id: i.id, prompt_preview: i.prompt.slice(0, 120) } : {}), est_min: minutes(i, fallback) });

/** Goal competencies in prerequisite order (prerequisites first), then the rest alphabetically. */
function prerequisiteOrder(comps: Record<string, Competency>, scope: Iterable<string>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const visit = (c: string, depth = 0) => {
    if (seen.has(c) || depth > 50) return;
    seen.add(c);
    for (const p of comps[c]?.prerequisites ?? []) visit(p, depth + 1);
    out.push(c);
  };
  for (const c of [...scope].sort()) visit(c);
  return out;
}

const dependents = (comps: Record<string, Competency>, c: string) => Object.values(comps).filter((x) => x.prerequisites.includes(c)).length;
/** Review priority (§7.3): forgetting risk × importance × how much builds on it × deadline urgency. */
function priority(c: Ctx, s: MemoryState): number {
  const w = WEIGHT[c.comps[s.competency]?.importance ?? "supporting"];
  const days = c.target !== undefined ? (c.target - c.now.getTime()) / DAY : Infinity;
  return (1 - (s.r_now ?? 0)) * w * (1 + 0.5 * dependents(c.comps, s.competency)) * (1 + 2 / Math.max(1, days));
}

function candidates(c: Ctx, sessionId?: string): { list: (Entry & { priority: number })[]; deferred: Deferred[] } {
  const list: (Entry & { priority: number })[] = [];
  const deferred: Deferred[] = [];
  const endOfDay = Date.parse(`${c.today}T00:00:00Z`) + 2 * DAY; // generous: anything due by tomorrow's study-day start
  const sessionsToday = new Set([`day:${c.today}`, ...(sessionId ? [sessionId] : []), ...(c.d.sessions ?? []).filter((s) => studyDay(Date.parse(s.started_at), c.d.settings) === c.today).map((s) => s.id)]);
  const lastItem = new Map<string, Trial>();
  for (const t of c.trials) lastItem.set(t.unit, t);

  for (const s of c.states.values()) {
    const last = lastItem.get(s.unit);
    if (s.requeue_sessions.some((x) => sessionsToday.has(x))) {
      const fam = last?.item_id ? c.items.find((i) => i.id === last.item_id)?.family : undefined;
      const it = s.kind === "item" ? c.items.find((i) => i.id === s.unit) : pickItem(c, s.competency, last?.item_id, fam);
      list.push({ ...withItem({ rule: "requeue", target: s.competency, reason: `failed earlier in this session; retry until recalled (successive relearning)`, evidence: last ? [last.id] : [] }, it, REVIEW_MIN), priority: 10 });
      continue;
    }
    if (s.due_at && Date.parse(s.due_at) <= c.now.getTime()) {
      const it = s.kind === "item" ? c.items.find((i) => i.id === s.unit) : pickItem(c, s.competency, last?.item_id);
      const r = s.r_now !== undefined ? `${Math.round(s.r_now * 100)}%` : "unknown";
      list.push({ ...withItem({ rule: "due_review", target: s.competency, reason: `due since ${s.due_at.slice(0, 10)}; estimated recall now ${r}${s.lapsed ? " (lapsed)" : ""}`, evidence: last ? [last.id] : [] }, it, REVIEW_MIN), priority: priority(c, s) });
    }
  }
  for (const f of pendingFollowups(c.trials, c.states)) {
    if (Date.parse(f.due_at) > endOfDay || list.some((e) => e.rule === "requeue" && e.target === f.competency)) continue;
    const it = pickItem(c, f.competency, f.different_variant ? lastItem.get(f.unit)?.item_id : undefined);
    const i = list.findIndex((e) => e.rule === "due_review" && e.target === f.competency);
    if (i >= 0) list.splice(i, 1);
    list.push({ ...withItem({ rule: "hypercorrect", target: f.competency, reason: f.reason, evidence: [f.error_id] }, it, REVIEW_MIN), priority: 5 });
  }
  // Open activities: attempted or not, but never assessed or closed. Old untouched ones are listed as stale.
  const assessed = new Set(effective(c.d.assessments).map((a) => a.activity_id));
  const closed = new Set((c.d.activity_closes ?? []).map((x) => x.activity_id));
  const staleDays = c.d.settings?.stale_activity_days ?? 14;
  for (const a of c.d.activities) {
    if (assessed.has(a.id) || closed.has(a.id) || a.role === "review") continue;
    const lastTouch = Math.max(Date.parse(a.created_at), ...c.d.attempts.filter((x) => x.activity_id === a.id).map((x) => Date.parse(x.submitted_at)));
    const target = compsOf(a)[0] ?? "uncategorized";
    if (c.now.getTime() - lastTouch > staleDays * DAY) deferred.push({ rule: "open_activity", target, activity_id: a.id, deferred_reason: "stale", reason: `"${a.title}" untouched for over ${staleDays} days; resume it or close it with activity_close` });
    else list.push({ rule: "open_activity", target, activity_id: a.id, prompt_preview: a.title.slice(0, 120), est_min: ACTIVITY_MIN, reason: `open: "${a.title}" is not assessed yet`, evidence: [a.id], priority: 1 });
  }
  const order = prerequisiteOrder(c.comps, c.scope);
  const acquired = (x: string) => { const s = c.states.get(x); return !!s && s.status !== "not_started" && s.status !== "learning"; };
  for (const comp of order) {
    const s = c.states.get(comp);
    const status = s?.status ?? "not_started";
    if (list.some((e) => e.target === comp && (e.rule === "requeue" || e.rule === "due_review" || e.rule === "hypercorrect"))) continue;
    if (status === "learning") {
      const it = pickItem(c, comp);
      const need = Math.max(1, 3 - (s?.trials ?? 0));
      list.push({ ...withItem({ rule: "drill", target: comp, reason: `practised but not yet acquired: aim for 3 correct retrievals spaced within the session (${need} more at least)`, evidence: [] }, it, 3 * REVIEW_MIN), priority: 0.5 });
      continue;
    }
    if (status !== "not_started") {
      const p = c.prog.get(comp);
      if (p && !p.mastery_claim_supported && !/spaced retrieval review when due/.test(p.suggested_next) && c.scope.has(comp))
        list.push({ rule: "ladder", target: comp, est_min: LADDER_MIN, reason: `${p.suggested_next} (${p.rationale})`, evidence: [], priority: 0.3 });
      continue;
    }
    const missing = (c.comps[comp]?.prerequisites ?? []).filter((p) => !acquired(p));
    if (missing.length) { deferred.push({ rule: "new", target: comp, deferred_reason: "blocked", reason: `waits for prerequisite(s) ${missing.join(", ")}` }); continue; }
    const isPrereq = !c.scope.has(comp);
    const prereqs = c.comps[comp]?.prerequisites ?? [];
    const advanced = prereqs.length > 0 && prereqs.every((p) => c.states.get(p)?.durable);
    const how = advanced ? "its prerequisites are durable, so try a full problem first and study the solution after" : "start with a prequestion, then a worked example and a completion problem";
    const it = c.items.find((i) => i.competency === comp && i.kind === "prequestion" && !i.retired);
    list.push({ rule: isPrereq ? "prerequisite" : "new", target: comp, ...(it ? { item_id: it.id, prompt_preview: it.prompt.slice(0, 120) } : {}), est_min: NEW_MIN, reason: `${isPrereq ? "prerequisite of a goal competency" : "new"}: ${how}`, evidence: [], priority: (isPrereq ? 0.4 : 0.1) + 0.01 * WEIGHT[c.comps[comp]?.importance ?? "core"] });
  }
  const rank = (e: Entry) => RULES.indexOf(e.rule);
  list.sort((a, b) => rank(a) - rank(b) || b.priority - a.priority || a.target.localeCompare(b.target));
  return { list, deferred };
}

function context(d: StudyData, o: PlanOpts, pre?: Precomputed): Ctx {
  const trials = pre?.trials ?? trialsOf(d);
  const states = pre?.states ?? memoryStates(d, { now: o.now }, trials);
  const prog = pre?.progress ?? progress(d, undefined, { trials, states });
  const goals = activeGoals(d.goals).filter((g) => !o.goal_id || g.id === o.goal_id);
  const scope = new Set<string>(goals.length ? goals.flatMap((g) => g.competencies) : Object.keys(d.competencies));
  const targets = goals.map((g) => g.target_date).filter((x): x is string => !!x).map((x) => Date.parse(`${x}T00:00:00Z`)).filter((t) => t > o.now.getTime());
  return {
    d, now: o.now, today: studyDay(o.now.getTime(), d.settings), states, trials, prog: new Map(prog.map((p) => [p.competency, p])),
    goals, scope, items: d.items ?? [], comps: d.competencies, target: targets.length ? Math.min(...targets) : undefined,
  };
}

/** Plan the next step, today's session, or a week forecast (§7). Pure: same data and `now`, same plan. */
export function plan(d: StudyData, o: PlanOpts, pre?: Precomputed): Plan {
  const c = context(d, o, pre);
  const b = band(c.trials, bandTarget(c.goals));
  const budget = o.budget_min ?? (c.goals.length ? Math.min(...c.goals.map((g) => g.daily_budget_min)) : DEFAULT_BUDGET);
  const { list, deferred } = candidates(c, o.session_id);
  const notes: string[] = [];
  const base = { now: o.now.toISOString(), horizon: o.horizon, budget_min: budget, band: b };
  const strip = ({ priority: _p, ...e }: Entry & { priority: number }): Entry => e;
  if (o.horizon === "next") {
    const pick = list.slice(0, 3).map(strip);
    if (!pick.length) notes.push("nothing is due and no goal names new material; set a goal with goal_set or add competencies");
    return { ...base, est_min: pick[0]?.est_min ?? 0, blocks: pick.length ? [{ kind: "next", entries: pick.slice(0, 1) }, ...(pick.length > 1 ? [{ kind: "alternatives", entries: pick.slice(1) }] : [])] : [], deferred, notes };
  }
  if (o.horizon === "week") return { ...week(c, list, deferred, budget, b), deferred };
  return today(c, list, deferred, budget, b, notes);
}

/** Goal-scope units with any practice: each needs one retrieval in the two days before a target date (§7.3, §20.2). */
const startedUnits = (c: Ctx): number => [...c.scope].filter((x) => (c.states.get(x)?.status ?? "not_started") !== "not_started").length;
/** Reviews the two days before a target date hold: 2 × (budget − bookends) / REVIEW_MIN. */
const examWindowCap = (budget: number): number => 2 * Math.floor((budget - OPENING_MIN - CLOSING_MIN) / REVIEW_MIN);
const coverageNote = (started: number, budget: number, cap: number): string =>
  `${started} units are started; at ${budget} min/day the two days before the target date can retrieve about ${cap}, so new material waits until after the target date (or raise the budget)`;

function today(c: Ctx, list: (Entry & { priority: number })[], deferred: Deferred[], budget: number, b: ReturnType<typeof band>, notes: string[]): Plan {
  const low = b.state === "low";
  const cap = low ? Math.round(budget * 0.7) : budget;
  const pct = (x: number) => `${Math.round(x * 100)}%`;
  if (low) notes.push(`first-try success is ${pct(b.first_try_success ?? 0)} over the last ${b.n}: below ${pct(b.target - 0.15)} (the ${pct(b.target)} retention target minus 15 points), so new material pauses, problems get more scaffolding and the plan uses 70% of the budget`);
  if (b.state === "high") notes.push(`first-try success is ${pct(b.first_try_success ?? 0)} over the last ${b.n}, clearly above the ${pct(b.target)} retention target: items may be too easy; prefer harder variants, far-transfer items or a full problem before the worked example`);
  const reviews = list.filter((e) => e.rule === "requeue" || e.rule === "hypercorrect" || e.rule === "due_review");
  const backlog = reviews.reduce((s, e) => s + e.est_min, 0);
  const firsts = c.trials.filter((t) => t.counted).slice(-20);
  const rate = firsts.length ? firsts.filter((t) => t.correct).length / firsts.length : 1;
  // The bookends (opening 2 + closing 3 minutes) are reserved up front: they are the "+5 minutes" of the new-material gate (§7.2).
  let used = CLOSING_MIN + OPENING_MIN;
  const keep: Entry[] = [];
  // Coverage (§7.3, §20.2): before a target date, every started unit needs one retrieval in the last two days, which hold
  // about 2 × (budget − bookends) / REVIEW_MIN reviews. New material waits rather than start a unit the exam window cannot cover.
  const started = startedUnits(c);
  const windowCap = examWindowCap(budget);
  const full = c.target !== undefined && started + 1 > windowCap;
  const newGate = (): DeferReason | undefined => (low ? "band" : rate < 0.65 && firsts.length >= 5 ? "band" : backlog > budget ? "backlog" : full ? "budget" : undefined);
  if (full && list.some((e) => e.rule === "new")) notes.push(coverageNote(started, budget, windowCap));
  // Ladder steps deepen what is started; they may not crowd out the day's first new unit when new material is allowed,
  // or a goal never gets past its first competency on a small budget.
  const pendingNew = list.find((e) => e.rule === "new");
  let reserve = pendingNew && !newGate() ? pendingNew.est_min : 0;
  const groups = confusableGroups(c.comps, c.d.reviews);
  const over = `does not fit today's ${cap} min${low ? ` (70% of ${budget})` : ""} budget`;
  const cause = (why: DeferReason, e: Entry): string => {
    if (why === "band") return low ? `first-try success is below ${pct(b.target - 0.15)} (the retention target minus 15 points), so new material pauses` : "first-try success over the last 20 first tries is below 65%, so new material pauses";
    if (why === "backlog" && e.rule === "new") return `due reviews (${round1(backlog)} min) exceed today's ${budget} min budget, so new material waits`;
    if (why === "budget" && e.rule === "new" && full) return "the two days before the target date cannot retrieve another started unit";
    const look = [...(groups.get(e.target) ?? [])].filter((x) => x !== e.target);
    const pair = e.rule === "due_review" && look.length ? `; it has look-alikes (${look.join(", ")}): when it comes up, review them together and name the method first` : "";
    return `${over}${why === "backlog" ? ", carried to tomorrow" : ""}${pair}`;
  };
  const defer = (e: Entry, why: DeferReason) => deferred.push({ rule: e.rule, target: e.target, ...(e.activity_id ? { activity_id: e.activity_id } : {}), deferred_reason: why, reason: cause(why, e), step: e.reason });
  // Triage (§7.7): reviews by rule and priority first; then the rest. New material has its own gate.
  for (const e of list) {
    const fits = used + e.est_min + (e.rule === "ladder" ? reserve : 0) <= cap;
    if (e.rule === "new") {
      reserve = 0;
      const why = newGate() ?? (used + e.est_min > cap ? "budget" : undefined);
      if (why) { defer(e, why); continue; }
    } else if (!fits) { defer(e, e.rule === "due_review" ? "backlog" : "budget"); continue; }
    keep.push(e);
    used += e.est_min;
  }
  const carried = deferred.filter((x) => x.rule === "due_review" && x.deferred_reason === "backlog").length;
  if (carried) notes.push(`${carried} review(s) carried to tomorrow; at ${budget} min/day the backlog clears in about ${Math.max(1, Math.ceil(backlog / budget))} day(s).`);

  const strip = ({ priority: _p, ...e }: Entry & { priority?: number }): Entry => e;
  const blocks: Block[] = [];
  const news = keep.filter((e) => e.rule === "new" || e.rule === "prerequisite");
  const firstNew = news[0];
  const lastStudied = c.trials.at(-1)?.competency;
  // The opening prequestion is the first step of the first new unit: it carries the item, and the unit's own entry
  // continues from it instead of asking for a prequestion again.
  if (firstNew) {
    const { item_id, prompt_preview } = firstNew;
    blocks.push({ kind: "opening_retrieval", entries: [{ rule: "prequestion", target: firstNew.target, ...(item_id ? { item_id } : {}), ...(prompt_preview ? { prompt_preview } : {}), est_min: OPENING_MIN, reason: `prequestion: try to answer before any explanation of ${firstNew.target}; guessing wrong now still helps it stick later`, evidence: [] }] });
    const i = keep.indexOf(firstNew);
    const { item_id: _i, prompt_preview: _p, ...rest } = firstNew;
    keep[i] = { ...rest, reason: rest.reason.replace("start with a prequestion, then a worked example", "after the opening prequestion: a worked example") };
  } else if (lastStudied && keep.length) blocks.push({ kind: "opening_retrieval", entries: [{ rule: "free_recall", target: lastStudied, est_min: OPENING_MIN, reason: `free recall: without notes, list what you remember about ${lastStudied} from last time`, evidence: [] }] });
  const rev = keep.filter((e) => e.rule === "requeue" || e.rule === "hypercorrect" || e.rule === "due_review").map(strip);
  if (rev.length) {
    const il = interleave(rev.map((e) => ({ ...e, competency: e.target })), groups, c.states, c.now);
    blocks.push({ kind: "reviews", entries: il.entries.map(({ competency: _c, ...e }) => e), mode: il.mode, note: il.reason });
  }
  const push = (kind: string, rules: Entry["rule"][]) => { const es = keep.filter((e) => rules.includes(e.rule)).map(strip); if (es.length) blocks.push({ kind, entries: es }); };
  push("drills", ["drill"]);
  push("open_work", ["open_activity", "ladder"]);
  push("new", ["prerequisite", "new"]);
  if (blocks.length) blocks.push({ kind: "closing_retrieval", entries: [{ rule: "free_recall", target: [...new Set(keep.map((e) => e.target))].join(", "), est_min: CLOSING_MIN, reason: "closing retrieval: without notes, write the key ideas from today and one question you still have", evidence: [] }] });
  else notes.push("nothing is due and nothing new fits; a rest day is fine");
  const est = blocks.reduce((s, bl) => s + bl.entries.reduce((x, e) => x + e.est_min, 0), 0);
  const blockedN = deferred.filter((x) => x.deferred_reason === "blocked").length;
  if (blocks.length && cap - est >= NEW_MIN && blockedN) notes.push(`${round1(est)} of ${budget} min planned: ${blockedN} unit(s) wait for prerequisites that are introduced today, so the rest of the time is free (or extra practice on today's unit)`);
  return { now: c.now.toISOString(), horizon: "today", budget_min: budget, est_min: round1(est), blocks, deferred, band: b, notes };
}

const WEEKDAY = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
/** A forecast, not a commitment (§7.8): due reviews land on study days; new material fills what is left, never in the last 2 days before the target. */
function week(c: Ctx, list: Entry[], deferred: Deferred[], budget: number, b: ReturnType<typeof band>): Omit<Plan, "deferred"> {
  const studyDays = new Set<string>(c.goals.flatMap((g) => g.study_days ?? []));
  // Weekdays of the learner's study day (settings.timezone), not of UTC.
  const isStudy = (t: number) => !studyDays.size || studyDays.has(WEEKDAY[new Date(`${studyDay(t, c.d.settings)}T00:00:00Z`).getUTCDay()]!);
  const queue = list.filter((e) => e.rule === "new" || e.rule === "prerequisite");
  // A unit blocked only by prerequisites becomes available the day after its last prerequisite is introduced in the
  // forecast (or tomorrow, for one being drilled today), so a chain of prerequisites still fills the week.
  let blocked = deferred.filter((x) => x.rule === "new" && x.deferred_reason === "blocked").map((x) => x.target);
  const learned = new Set<string>([...c.states.entries()].filter(([, s]) => s.status !== "not_started").map(([k]) => k));
  const unblock = () => {
    const ready = blocked.filter((k) => (c.comps[k]?.prerequisites ?? []).every((p) => learned.has(p)));
    blocked = blocked.filter((k) => !ready.includes(k));
    for (const k of ready) queue.push({ rule: c.scope.has(k) ? "new" : "prerequisite", target: k, est_min: NEW_MIN, reason: "available once its prerequisites are introduced", evidence: [] });
  };
  // The coverage gate of today() (§7.2), carried forward: each forecast new unit is one more started unit the
  // two days before the target date must retrieve. Prerequisites outside the goal scope are not counted, as in today().
  let started = startedUnits(c);
  const windowCap = examWindowCap(budget);
  let gated = false;
  const dueAt = [...c.states.values()].filter((s) => s.due_at).map((s) => Date.parse(s.due_at!));
  const days: Day[] = [];
  let carry = list.filter((e) => e.rule !== "new" && e.rule !== "prerequisite").length;
  for (let i = 0; i < 7; i++) {
    const t = c.now.getTime() + i * DAY;
    const date = studyDay(t, c.d.settings);
    const study = isStudy(t);
    const due = i === 0 ? 0 : dueAt.filter((x) => x > c.now.getTime() + (i - 1) * DAY && x <= t).length;
    carry += due;
    const day: Day = { date, study_day: study, est_min: 0, reviews: 0, new: [], reason: "not one of the goal's study days: nothing planned" };
    const why: string[] = [];
    if (i > 0) unblock();
    if (study) {
      day.reviews = Math.min(carry, Math.floor((budget - CLOSING_MIN) / REVIEW_MIN));
      carry -= day.reviews;
      day.est_min = day.reviews * REVIEW_MIN + CLOSING_MIN;
      why.push(day.reviews ? `${day.reviews} review(s) due by then${carry ? `, ${carry} more carried over the budget` : ""}` : "no reviews due");
      const nearTarget = c.target !== undefined && c.target - t <= 2 * DAY && c.target > t;
      if (nearTarget) { day.note = "retrieval only: the target date is close"; why.push("no new material: the target date is within two days"); }
      else if (b.state === "low") why.push("no new material: first-try success is below the band (the retention target minus 15 points)");
      else {
        const beforeTarget = c.target !== undefined && t < c.target;
        while (queue.length && day.est_min + NEW_MIN + OPENING_MIN <= budget) {
          const next = queue[0]!;
          if (next.rule === "new" && beforeTarget && started + 1 > windowCap) { gated = true; break; }
          queue.shift();
          if (next.rule === "new") started++;
          day.new.push(next.target);
          day.est_min += NEW_MIN + (day.new.length === 1 ? OPENING_MIN : 0);
        }
        if (day.new.length) why.push(`new: ${day.new.join(", ")} (next in prerequisite and importance order, ${NEW_MIN} min each, fit in the ${budget} min budget)`);
        else if (queue.length) why.push(gated ? "no new material: the two days before the target date cannot retrieve another started unit" : `no new material: the next unit (${NEW_MIN} min) does not fit after the reviews`);
        else if (blocked.length) why.push("no new material: the rest waits for prerequisites");
      }
      day.reason = why.join("; ");
    }
    days.push(day);
    for (const k of day.new) learned.add(k);
  }
  const est = days.reduce((s, d) => s + d.est_min, 0);
  const notes = ["forecast: assumes every review succeeds and each new unit is learned the day it is introduced; the real plan is recomputed each day"];
  if (blocked.length) notes.push(`${blocked.length} unit(s) still wait for prerequisites at the end of the week: ${blocked.slice(0, 5).join(", ")}`);
  if (gated) notes.push(coverageNote(started, budget, windowCap));
  return { now: c.now.toISOString(), horizon: "week", budget_min: budget, est_min: est, blocks: [], days, band: b, notes };
}
