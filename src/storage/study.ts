import { iso } from "../core/clock.js";
import { ChironError } from "../core/errors.js";
import { SCHEMAS } from "../core/version.js";
import { compsOf, DAY, effective } from "../domain/evidence.js";
import { assistanceForRung, checkItem, revealKey, PASSIVE_SHARE, RUNG_NAMES } from "../domain/hints.js";
import { requireMisconception } from "../domain/calibration.js";
import { confusableGroups, interleave, partnerGaps } from "../domain/interleave.js";
import { variantGap } from "../domain/mastery.js";
import { activeGoals, type StudyData } from "../domain/memory.js";
import { plan, type Horizon } from "../domain/planner.js";
import { ITEM_MINUTES, type ActivityClose, type AttemptSupersede, type Goal, type Hint, type Item, type Lab, type Session, type SessionEnd } from "../domain/schema.js";
import { newId, PREFIX } from "./ids.js";
import { loadState } from "./load.js";
import { derivedViews, tagStudy } from "./memo.js";
import { persist, type Ctx, type Kind, type Problem } from "./records.js";
import { readCompetencies, recordReview } from "./store.js";

const nowIso = (ctx: Ctx) => iso(ctx.rt.clock.now());
const need = <T>(x: T | undefined, what: string, code: "NOT_FOUND" | "GOAL_NOT_FOUND" | "SESSION_NOT_OPEN" = "NOT_FOUND"): T => {
  if (x === undefined) throw new ChironError(code, `${what} not found`);
  return x;
};
const base = (ctx: Ctx, prefix: string) => ({ id: newId(prefix, ctx.rt.clock), project_id: ctx.project.meta.id });

/** Revisions replace what they supersede: only the newest revision of an item is live. */
export const liveItems = (items: Item[]): Item[] => { const old = new Set(items.map((i) => i.supersedes).filter(Boolean)); return items.filter((i) => !old.has(i.id)); };

/** Everything the derived views need, as one StudyData, plus any unreadable files. */
export async function loadStudy(ctx: Ctx, only?: Kind[]): Promise<{ d: StudyData; problems: Problem[]; raw: Awaited<ReturnType<typeof loadState>> }> {
  const [st, competencies] = await Promise.all([loadState(ctx, only), readCompetencies(ctx)]);
  const d: StudyData = {
    activities: st.activitys, attempts: st.attempts, assessments: st.assessments, reviews: st.reviews, competencies,
    items: liveItems(st.items), hints: st.hints, goals: st.goals, sessions: st.sessions, session_ends: st.session_ends, activity_closes: st.activity_closes,
    ...(ctx.project.meta.settings ? { settings: ctx.project.meta.settings } : {}),
  };
  // The memo key covers everything `d` is built from: the record set, the competencies file and the settings.
  const key = st.index_tag === undefined ? undefined : `${ctx.project.root}|${ctx.project.meta.id}|${st.index_tag}|${JSON.stringify(competencies)}|${JSON.stringify(d.settings ?? null)}`;
  return { d: tagStudy(d, key), problems: st.problems, raw: st };
}

// ───────── goals ─────────
export interface GoalInput {
  goal_id?: string | undefined; title?: string | undefined; competencies?: string[] | undefined; target_date?: string | undefined; clear_target_date?: boolean | undefined;
  daily_budget_min?: number | undefined; weekly_budget_min?: number | undefined; study_days?: Goal["study_days"]; desired_retention?: number | undefined;
  intention_when?: string | undefined; intention_where?: string | undefined; status?: Goal["status"] | undefined;
}
/** Create a goal, or a revision that supersedes the current one (records are never edited in place). */
export async function setGoal(ctx: Ctx, i: GoalInput) {
  const { d } = await loadStudy(ctx, ["goal"]);
  const prev = i.goal_id ? need(activeOrCurrent(d.goals ?? []).find((g) => g.id === i.goal_id), `goal ${i.goal_id}`, "GOAL_NOT_FOUND") : undefined;
  if (!prev && (!i.title || !i.competencies?.length)) throw new ChironError("INVALID_INPUT", "a new goal needs a title and at least one competency");
  const pick = <K extends keyof Goal>(k: K, v: Goal[K] | undefined) => (v !== undefined ? { [k]: v } : prev && prev[k] !== undefined ? { [k]: prev[k] } : {});
  const intention = i.intention_when ? { when: i.intention_when, ...(i.intention_where ? { where: i.intention_where } : {}) } : prev?.intention;
  const target = i.clear_target_date ? undefined : (i.target_date ?? prev?.target_date);
  const rec = {
    schema: SCHEMAS.goal, ...base(ctx, PREFIX.goal), title: i.title ?? prev!.title, competencies: i.competencies ?? prev!.competencies,
    ...(target ? { target_date: target } : {}), desired_retention: i.desired_retention ?? prev?.desired_retention ?? 0.9, daily_budget_min: i.daily_budget_min ?? prev?.daily_budget_min ?? 20,
    ...pick("weekly_budget_min", i.weekly_budget_min), ...pick("study_days", i.study_days), ...(intention ? { intention } : {}),
    status: i.status ?? prev?.status ?? "active", ...(prev ? { supersedes: prev.id } : {}), created_at: nowIso(ctx),
  } as Goal;
  const comps = await readCompetencies(ctx);
  const warnings = rec.competencies.filter((c) => !comps[c]).map((c) => `competency "${c}" is not defined yet; add it with chiron_competency_upsert so the planner can order it`);
  if (rec.target_date && Date.parse(`${rec.target_date}T23:59:59Z`) < ctx.rt.clock.now().getTime()) warnings.push(`target_date ${rec.target_date} is in the past`);
  if (!rec.intention) warnings.push("no intention set: deciding when and where to study (intention_when) makes it more likely to happen");
  return { goal: await persist(ctx, "goal", rec), created: !prev, warnings };
}
const activeOrCurrent = (goals: Goal[]) => { const old = new Set(goals.map((g) => g.supersedes).filter(Boolean)); return goals.filter((g) => !old.has(g.id)); };

// ───────── sessions ─────────
export const openSessions = (d: StudyData): Session[] => { const ended = new Set((d.session_ends ?? []).map((e) => e.session_id)); return (d.sessions ?? []).filter((s) => !ended.has(s.id)); };
const SESSION_IDLE_MS = 3 * 3_600_000;
export const lastActivityIn = (d: StudyData, s: Session): number => {
  const times = [Date.parse(s.started_at), ...d.attempts.filter((a) => a.session_id === s.id).map((a) => Date.parse(a.submitted_at)), ...d.reviews.filter((r) => r.session_id === s.id).map((r) => Date.parse(r.performed_at)), ...(d.hints ?? []).filter((h) => h.session_id === s.id).map((h) => Date.parse(h.given_at))];
  return Math.max(...times);
};

/** Start a session, or resume the host's open one. A session idle for over 3 hours is closed as `inferred` first. */
export async function startSession(ctx: Ctx, i: { goal_id?: string | undefined; host?: string | undefined; planned_min?: number | undefined }) {
  const { d } = await loadStudy(ctx);
  if (i.goal_id) need(activeGoals(d.goals).find((g) => g.id === i.goal_id), `active goal ${i.goal_id}`, "GOAL_NOT_FOUND");
  const now = ctx.rt.clock.now();
  let closed: string | undefined;
  for (const s of openSessions(d).filter((x) => (x.host ?? "") === (i.host ?? ""))) {
    const last = lastActivityIn(d, s);
    if (now.getTime() - last < SESSION_IDLE_MS) return { session: s, resumed: true, plan: plan(d, { now, horizon: "today", goal_id: s.goal_id, session_id: s.id }, derivedViews(d, now)) };
    const end: SessionEnd = { schema: SCHEMAS.session_end, ...base(ctx, PREFIX.session), session_id: s.id, ended_at: iso(new Date(last)), minutes: Math.round((last - Date.parse(s.started_at)) / 60_000), end_reason: "inferred" };
    await persist(ctx, "session_end", end);
    closed = s.id;
  }
  const rec: Session = { schema: SCHEMAS.session, ...base(ctx, PREFIX.session), ...(i.goal_id ? { goal_id: i.goal_id } : {}), ...(i.host ? { host: i.host } : {}), started_at: iso(now) };
  // The plan's budget is what this session is planned to take, so the timeline can set minutes against it.
  const p = plan({ ...d, sessions: [...(d.sessions ?? []), rec] }, { now, horizon: "today", goal_id: i.goal_id, budget_min: i.planned_min, session_id: rec.id });
  const session = await persist(ctx, "session", { ...rec, planned_min: i.planned_min || p.budget_min });
  return { session, resumed: false, ...(closed ? { closed_inferred: closed } : {}), plan: p };
}

export interface SessionEndInput { session_id: string; end_reason: SessionEnd["end_reason"]; next_intention_when?: string | undefined; next_intention_where?: string | undefined; learner_share?: number | undefined; note?: string | undefined; closing_recall?: string | undefined }
export async function endSession(ctx: Ctx, i: SessionEndInput) {
  const { d } = await loadStudy(ctx);
  const s = need((d.sessions ?? []).find((x) => x.id === i.session_id), `session ${i.session_id}`);
  if (!openSessions(d).some((x) => x.id === s.id)) throw new ChironError("SESSION_NOT_OPEN", `session ${s.id} has already ended`);
  const now = ctx.rt.clock.now();
  const minutes = Math.round(((now.getTime() - Date.parse(s.started_at)) / 60_000) * 10) / 10;
  const next = i.next_intention_when ? `${i.next_intention_when}${i.next_intention_where ? ` at ${i.next_intention_where}` : ""}` : undefined;
  const rec: SessionEnd = {
    schema: SCHEMAS.session_end, ...base(ctx, PREFIX.session), session_id: s.id, ended_at: iso(now), minutes: Math.min(1440, minutes), end_reason: i.end_reason,
    ...(next ? { next_intention: next } : {}), ...(i.learner_share !== undefined ? { learner_share: i.learner_share } : {}), ...(i.note ? { note: i.note } : {}),
    ...(i.closing_recall?.trim() ? { closing_recall: i.closing_recall.trim() } : {}),
  };
  await persist(ctx, "session_end", rec);
  const attempts = d.attempts.filter((a) => a.session_id === s.id);
  const reviews = d.reviews.filter((r) => r.session_id === s.id);
  const warnings: string[] = [];
  if (i.learner_share !== undefined && i.learner_share < PASSIVE_SHARE) warnings.push(`the learner produced for ${Math.round(i.learner_share * 100)}% of the session; aim for more of their own retrieval and problem solving next time`);
  const closing = !!rec.closing_recall || reviews.some((r) => Date.parse(r.performed_at) >= now.getTime() - 10 * 60_000);
  if (!closing && (attempts.length || reviews.length)) warnings.push("no closing retrieval recorded: before stopping, ask the learner to write the key ideas from memory and pass their words as closing_recall");
  if (!next) warnings.push("no next intention: ask when and where the learner will study next");
  return { minutes: rec.minutes, attempts: attempts.length, reviews: reviews.length, closing_retrieval: closing, warnings };
}

// ───────── hints ─────────
export interface HintInput { session_id?: string | undefined; activity_id?: string | undefined; item_id?: string | undefined; competency?: string | undefined; rung: number; requested_by: Hint["requested_by"]; after_attempt: boolean; summary: string }
export const recordHint = (ctx: Ctx, i: HintInput) => saveHint(ctx, i, false);
/** `tried`: the server itself saw the learner's non-blank try (item_check), so after_attempt needs no record. */
async function saveHint(ctx: Ctx, i: HintInput, tried: boolean) {
  const { d } = await loadStudy(ctx, ["activity", "item", "session", "hint", "attempt", "review"]);
  if (i.activity_id) need(d.activities.find((a) => a.id === i.activity_id), `activity ${i.activity_id}`);
  const item = i.item_id ? need(d.items!.find((x) => x.id === i.item_id), `item ${i.item_id}`) : undefined;
  if (i.session_id) need(d.sessions!.find((s) => s.id === i.session_id), `session ${i.session_id}`);
  const competency = i.competency ?? item?.competency ?? (i.activity_id ? compsOf(d.activities.find((a) => a.id === i.activity_id))[0] : undefined);
  const warnings: string[] = [];
  // after_attempt is checked, not trusted: a hint counts as after an attempt only when a try on its activity or item
  // is on record (an attempt, or a review, which item_check with session_id writes).
  let afterAttempt = i.after_attempt;
  const onRecord = (i.activity_id && (d.attempts.some((a) => a.activity_id === i.activity_id) || d.reviews.some((r) => r.activity_id === i.activity_id)))
    || (i.item_id && (d.attempts.some((a) => a.item_id === i.item_id) || d.reviews.some((r) => r.item_id === i.item_id)));
  if (afterAttempt && !tried && (i.activity_id || i.item_id) && !onRecord) {
    afterAttempt = false;
    warnings.push(`after_attempt was claimed but no try is recorded on this ${i.item_id ? "item" : "activity"}, so the hint is stored as before an attempt; record the learner's try first (${i.item_id ? "chiron_item_check with session_id, or chiron_review_record with item_id" : "chiron_attempt_record"})`);
  }
  const onTarget = (d.hints ?? []).filter((h) => (i.activity_id && h.activity_id === i.activity_id) || (i.item_id && h.item_id === i.item_id));
  const top = Math.max(0, ...onTarget.map((h) => h.rung));
  if (i.rung > (onTarget.length ? top + 1 : 1)) warnings.push(`rung ${i.rung} skips ${onTarget.length ? `rung ${top + 1} (highest so far: ${top})` : "the lower rungs (no hint recorded yet)"}: climb one rung at a time, and record each rung you give`);
  const rec = { schema: SCHEMAS.hint, ...base(ctx, PREFIX.hint), ...strip({ session_id: i.session_id, activity_id: i.activity_id, item_id: i.item_id, competency }), rung: i.rung, requested_by: i.requested_by, after_attempt: afterAttempt, summary: i.summary, given_at: nowIso(ctx) } as Hint;
  const hint = await persist(ctx, "hint", rec);
  if (i.rung === 4 && !afterAttempt) warnings.push("bottom-out hint before any attempt: the answer was given, so the next attempt counts as generated; offer a smaller hint first next time");
  return { hint_id: hint.id, rung_name: RUNG_NAMES[i.rung], implies: assistanceForRung(i.rung), after_attempt: afterAttempt, ...(warnings.length ? { warning: warnings.join("; "), warnings } : {}) };
}
const strip = <T extends Record<string, unknown>>(o: T): Partial<T> => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;

// ───────── activity close / attempt supersede ─────────
export async function closeActivity(ctx: Ctx, i: { activity_id: string; status: ActivityClose["status"]; reason: string; replaced_by?: string | undefined }) {
  const { d } = await loadStudy(ctx, ["activity", "attempt", "assessment", "activity_close"]);
  need(d.activities.find((a) => a.id === i.activity_id), `activity ${i.activity_id}`);
  if (i.replaced_by) need(d.activities.find((a) => a.id === i.replaced_by), `activity ${i.replaced_by}`);
  const was = d.assessments.some((a) => a.activity_id === i.activity_id) ? "assessed" : d.attempts.some((a) => a.activity_id === i.activity_id) ? "attempted" : "open";
  const prior = (d.activity_closes ?? []).find((c) => c.activity_id === i.activity_id);
  if (prior) return { closed: true, was, already: true, close: prior };
  const rec: ActivityClose = { schema: SCHEMAS.activity_close, ...base(ctx, "chcl"), activity_id: i.activity_id, status: i.status, reason: i.reason, ...(i.replaced_by ? { replaced_by: i.replaced_by } : {}), closed_at: nowIso(ctx) };
  return { closed: true, was, close: await persist(ctx, "activity_close", rec) };
}

export async function supersedeAttempt(ctx: Ctx, i: { attempt_id: string; reason: AttemptSupersede["reason"]; replacement_id?: string | undefined; note?: string | undefined }) {
  const st = await loadState(ctx, ["attempt", "assessment"]);
  if (st.supersededAttempts.has(i.attempt_id)) {
    const prior = st.attempt_supersedes.find((s) => s.attempt_id === i.attempt_id)!;
    return { superseded: true, already: true, record: prior, affected_assessments: citing(st.assessments, i.attempt_id) };
  }
  need(st.attempts.find((a) => a.id === i.attempt_id), `attempt ${i.attempt_id}`);
  if (i.replacement_id) need(st.attempts.find((a) => a.id === i.replacement_id), `attempt ${i.replacement_id}`);
  const rec: AttemptSupersede = { schema: SCHEMAS.attempt_supersede, ...base(ctx, "chsp"), attempt_id: i.attempt_id, reason: i.reason, ...(i.replacement_id ? { replacement_id: i.replacement_id } : {}), ...(i.note ? { note: i.note } : {}), created_at: nowIso(ctx) };
  const record = await persist(ctx, "attempt_supersede", rec);
  const affected = citing(st.assessments, i.attempt_id);
  return { superseded: true, record, affected_assessments: affected, ...(affected.length ? { note: "these assessments cite the superseded attempt and are flagged cites_superseded; record a revision if the evidence changed" } : {}) };
}
const citing = (as: { id: string; attempt_ids: string[] }[], id: string) => as.filter((a) => a.attempt_ids.includes(id)).map((a) => a.id);

// ───────── items ─────────
export type ItemBody = Omit<Item, "schema" | "id" | "project_id" | "created_at" | "supersedes">;
export async function upsertItem(ctx: Ctx, i: { item_id?: string | undefined; item: Omit<ItemBody, "vetted"> & { vetted?: boolean | undefined } }) {
  const { d, raw } = await loadStudy(ctx, ["item", "attempt", "review", "hint"]);
  const prev = i.item_id ? need(d.items!.find((x) => x.id === i.item_id), `item ${i.item_id}`) : undefined;
  const warnings: string[] = [];
  // Agent-written items start unvetted: they may be wrong, and only vetted items support a mastery claim. The agent's
  // own check of its key is not independent, so vetting needs a learner's try on an earlier version of the item.
  let vetted = i.item.author === "agent" ? false : i.item.vetted ?? true;
  if (i.item.author === "agent" && i.item.vetted === true) {
    if (prev && learnerTried(d, raw.items, prev.id)) vetted = true;
    else warnings.push("an agent-written item is stored unvetted until a learner's try confirms its key; after the learner has answered it, revise it with item_id and vetted true");
  }
  const rec = { ...i.item, schema: SCHEMAS.item, ...base(ctx, PREFIX.item), vetted, ...(prev ? { supersedes: prev.id } : {}), created_at: nowIso(ctx) } as Item;
  const item = await persist(ctx, "item", rec);
  const comps = await readCompetencies(ctx);
  warnings.push(...(comps[item.competency] ? [] : [`competency "${item.competency}" is not defined yet`]), ...variantGap(item.competency, liveItems([...d.items!, item])));
  if (!item.check) warnings.push("no check key: the item can only be graded by judgment");
  return { item_id: item.id, created: !prev, vetted: item.vetted, ...(prev ? { supersedes: prev.id } : {}), warnings };
}
/** The learner has answered this item (or an earlier version of it): a review or an attempt. Hints are not tries. */
function learnerTried(d: StudyData, all: Item[], id: string): boolean {
  const chain = new Set([id]);
  for (let x = all.find((it) => it.id === id); x?.supersedes; x = all.find((it) => it.id === x!.supersedes)) chain.add(x.supersedes);
  return d.reviews.some((r) => r.item_id && chain.has(r.item_id)) || d.attempts.some((a) => a.item_id && chain.has(a.item_id));
}

/** What the agent runs to check a lab item. Chiron never runs it. */
function labCommands(lab: Lab | undefined, id: string): Record<string, unknown> {
  if (!lab) return { note: `lab ${id} not found: judge by the competency, or recreate the lab with chiron_lab_create` };
  return { lab_id: lab.id, run_from: lab.dir, test_command: lab.test_command, ...(lab.hidden_test_command ? { hidden_test_command: lab.hidden_test_command } : {}), toolchain: lab.toolchain };
}

export interface ItemCheckInput {
  item_id: string; response?: string | undefined; order?: number[] | undefined; reveal: boolean; session_id?: string | undefined;
  confidence_pct?: number | undefined; misconception_tag?: string | undefined; no_misconception_reason?: string | undefined;
}
/**
 * Grade a response without revealing the key (§8.4). Reveal only after an attempt, and log it as a bottom-out hint.
 * With a session, a verdict or a reveal is also a review of the item (§9.1), so requeues survive the conversation.
 */
export async function checkItemResponse(ctx: Ctx, i: ItemCheckInput) {
  const { d, raw } = await loadStudy(ctx, ["item", "attempt", "review", "lab", "activity", "session"]);
  const item = need(d.items!.find((x) => x.id === i.item_id), `item ${i.item_id}`);
  if (i.session_id) need(d.sessions!.find((s) => s.id === i.session_id), `session ${i.session_id}`);
  // A blank response is not a try: it cannot unlock the answer.
  const answered = (i.response !== undefined && i.response.trim() !== "") || (i.order !== undefined && i.order.length > 0);
  const tried = answered || d.reviews.some((r) => r.item_id === item.id && (!i.session_id || r.session_id === i.session_id)) || d.attempts.some((a) => a.item_id === item.id);
  if (i.reveal && !tried) throw new ChironError("REVEAL_BEFORE_ATTEMPT", "the learner has not tried this item yet", "Get a first try (any non-blank answer, even a guess) and check it before revealing; offer a hint from the ladder instead.");
  const r = answered || item.check?.mode === "rubric" || item.check?.mode === "tests" ? checkItem(item, i.response, i.order) : {};
  const out: Record<string, unknown> = { ...(r.verdict ? { verdict: r.verdict } : {}), ...(r.wrong_positions?.length ? { wrong_positions: r.wrong_positions } : {}) };
  // The review this check writes: a reveal is a forgot at rung 4, otherwise the verdict decides.
  const outcome = i.reveal || r.verdict === "incorrect" ? "forgot" : r.verdict === "correct" ? "recalled" : undefined;
  const known = !!(await readCompetencies(ctx))[item.competency] || d.activities.some((a) => compsOf(a).includes(item.competency));
  const record = !!i.session_id && outcome !== undefined && known;
  if (record) requireMisconception(i.confidence_pct, outcome !== "recalled", !!i.misconception_tag, i.no_misconception_reason);
  if (r.agent_only) {
    const c = item.check;
    out["agent_only"] = c?.mode === "rubric" ? { key_ideas: c.key_ideas, ...(c.reference ? { reference: c.reference } : {}) } : c?.mode === "tests" ? labCommands(raw.labs.find((l) => l.id === c.lab_id), c.lab_id) : { note: "no key stored: judge against the competency" };
    out["note"] = "agent only: grade against these, and do not show them before the learner has answered";
  }
  if (i.reveal) {
    const key = revealKey(item);
    out["revealed"] = typeof key === "string" ? key : JSON.stringify(key);
    const h = await saveHint(ctx, { session_id: i.session_id, item_id: item.id, competency: item.competency, rung: 4, requested_by: "learner", after_attempt: true, summary: "answer revealed via item_check" }, true);
    out["hint_id"] = h.hint_id;
  }
  // A wrong answer or a revealed one (the reveal is generated help, even after a correct guess) comes back later.
  if (r.verdict === "incorrect" || i.reveal) {
    const variants = liveItems(d.items!).filter((x) => x.competency === item.competency && !x.retired && x.id !== item.id);
    const next = variants.find((x) => x.family !== undefined && x.family === item.family) ?? variants[0];
    out["requeue"] = { item_id: i.reveal && next ? next.id : item.id, ...(variants.length < 2 ? { author_variant: true } : {}) };
  }
  if (record) {
    const rv = await recordReview(ctx, {
      competency: item.competency, item_id: item.id, session_id: i.session_id, performed_at: nowIso(ctx), outcome: outcome!, assistance: i.reveal ? "generated" : "none",
      ...(i.reveal ? { hint_rung: 4 } : {}), transfer_probe: false, artifacts: [],
      ...(i.confidence_pct !== undefined ? { confidence_pct: i.confidence_pct } : {}), ...(i.misconception_tag ? { misconception_tag: i.misconception_tag } : {}),
      ...(i.no_misconception_reason ? { no_misconception_reason: i.no_misconception_reason } : {}),
    });
    out["review"] = { review_id: rv.review.id, outcome: rv.review.outcome, counted_as_first_try: rv.counted_as_first_try, due_at: rv.due_at };
  } else if (outcome !== undefined && !i.session_id) out["recorded"] = "nothing: pass session_id to record this check as a review of the item (do not also call chiron_review_record for it)";
  else if (outcome !== undefined && !known) out["recorded"] = `nothing: competency "${item.competency}" is not defined; add it with chiron_competency_upsert`;
  return out;
}

/** A short practice set: due units first, then the rest of the scope, interleaved across confusable competencies (§7.5). */
export async function practiceSet(ctx: Ctx, i: { competencies?: string[] | undefined; goal_id?: string | undefined; size: number; mode: "interleaved" | "blocked" | "auto" }) {
  const { d } = await loadStudy(ctx);
  const now = ctx.rt.clock.now();
  const { states } = derivedViews(d, now);
  const goals = activeGoals(d.goals).filter((g) => !i.goal_id || g.id === i.goal_id);
  const scope = new Set(i.competencies?.length ? i.competencies : goals.length ? goals.flatMap((g) => g.competencies) : Object.keys(d.competencies));
  const urgency = (c: string) => { const s = states.get(c); return s?.due_at ? Date.parse(s.due_at) : Infinity; };
  const pool = d.items!.filter((x) => scope.has(x.competency) && !x.retired && x.kind !== "prequestion")
    .sort((a, b) => urgency(a.competency) - urgency(b.competency) || Number(b.vetted) - Number(a.vetted) || a.id.localeCompare(b.id));
  // At most ceil(size / competencies) per competency, so one unit cannot crowd out the rest.
  const per = Math.max(1, Math.ceil(i.size / Math.max(1, new Set(pool.map((x) => x.competency)).size)));
  const counts = new Map<string, number>();
  const chosen = pool.filter((x) => { const n = counts.get(x.competency) ?? 0; if (n >= per) return false; counts.set(x.competency, n + 1); return true; }).slice(0, i.size);
  const entries = chosen.map((x) => ({ competency: x.competency, item_id: x.id, kind: x.kind, prompt: x.prompt, est_min: x.est_minutes ?? ITEM_MINUTES[x.kind] }));
  const il = i.mode === "blocked" ? { entries: entries.map((e) => ({ ...e, method_id_step: false })), mode: "blocked" as const, reason: "blocked on request" } : interleave(entries, confusableGroups(d.competencies, d.reviews), states, now);
  const gaps = [...scope].flatMap((c) => [...variantGap(c, d.items!), ...partnerGaps(c, d.competencies, d.items!)].map((g) => `${c}: ${g}`));
  return { set_id: `set_${now.getTime().toString(36)}`, mode: il.mode, reason: il.reason, items: il.entries, gaps, ...(chosen.length < i.size ? { note: `only ${chosen.length} item(s) available; author more with chiron_item_upsert` } : {}) };
}

export async function getPlan(ctx: Ctx, i: { horizon: Horizon; goal_id?: string | undefined; budget_min?: number | undefined; session_id?: string | undefined }) {
  const { d, problems } = await loadStudy(ctx);
  if (i.goal_id) need(activeGoals(d.goals).find((g) => g.id === i.goal_id), `active goal ${i.goal_id}`, "GOAL_NOT_FOUND");
  const now = ctx.rt.clock.now();
  return { ...plan(d, { now, ...i }, derivedViews(d, now)), problems };
}

/** Assessments citing a superseded attempt (bug 6): still read, but flagged. */
export const citesSuperseded = (assessments: { id: string; attempt_ids: string[] }[], superseded: Set<string>): Set<string> =>
  new Set(assessments.filter((a) => a.attempt_ids.some((x) => superseded.has(x))).map((a) => a.id));
export { DAY, effective };
