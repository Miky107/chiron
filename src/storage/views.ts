import { calibrationReport, pendingFollowups } from "../domain/calibration.js";
import { compsOf, effective } from "../domain/evidence.js";
import { activeGoals, band, bandTarget } from "../domain/memory.js";
import { outcomes } from "../domain/outcomes.js";
import { goalCoverage } from "../domain/planner.js";
import { progress as progressOf } from "../domain/progress.js";
import { timeline } from "../domain/timeline.js";
import { viewArtifact } from "./artifacts.js";
import { derivedViews } from "./memo.js";
import { extrasByCompetency, volumeOf } from "./learner-view.js";
import { listKind, type Ctx } from "./records.js";
import { citesSuperseded, loadStudy } from "./study.js";

export type ProgressView = "competencies" | "calibration" | "timeline" | "scheduler" | "outcomes";

/** Recent events listed by the timeline view unless `limit` asks for more: enough for a weekly review, small enough for context. */
const TIMELINE_EVENTS = 40;
/** Above this many competencies, the unfiltered competencies view lists one summary row each instead of the full detail. */
const FULL_DETAIL_MAX = 6;
/** Rows listed by the competencies summary and the scheduler view unless `limit` asks for more. */
const SUMMARY_ROWS = 40;
const SCHEDULER_ROWS = 20;

/** chiron_progress: one read model, five views (§16.3). Outputs stay compact at any scale; `limit` widens them. */
export async function progressView(ctx: Ctx, i: { competency?: string | undefined; view: ProgressView; limit?: number | undefined; weeks?: number | undefined }) {
  const { d, problems, raw } = await loadStudy(ctx);
  const now = ctx.rt.clock.now();
  const views = derivedViews(d, now);
  const { trials, states } = views;
  const scope = (c: string) => !i.competency || c === i.competency;
  const head = { project_id: ctx.project.meta.id, view: i.view, problems };
  if (i.view === "calibration") {
    const ts = trials.filter((t) => scope(t.competency));
    return { ...head, calibration: calibrationReport(ts, now, i.competency ?? "all"), followups_pending: pendingFollowups(ts, states) };
  }
  if (i.view === "scheduler") {
    const units = [...states.values()].filter((s) => scope(s.competency)).map((s) => ({
      unit: s.unit, competency: s.competency, kind: s.kind, status: s.status, lapsed: s.lapsed, S: s.s ?? null, D: s.d ?? null, R_now: s.r_now ?? null,
      due_at: s.due_at ?? null, desired_retention: s.desired_retention, deadline_capped: s.deadline_capped, first_tries: s.first_tries, lapses: s.lapses, relearn_days: s.relearn_days,
    }));
    units.sort((a, b) => (a.due_at ?? "~").localeCompare(b.due_at ?? "~") || a.unit.localeCompare(b.unit));
    const shown = units.slice(0, i.limit ?? SCHEDULER_ROWS);
    return { ...head, band: band(trials, bandTarget(activeGoals(d.goals))), units: shown, ...(shown.length < units.length ? { units_total: units.length } : {}) };
  }
  if (i.view === "outcomes") {
    const cov = (goal_id: string) => goalCoverage(d, { now, goal_id }, views);
    return { ...head, ...outcomes(d, trials, states, now, i.weeks ?? 1, cov, i.competency) };
  }
  if (i.view === "timeline") {
    const evs = [
      ...d.attempts.map((a) => ({ at: a.submitted_at, kind: "attempt", id: a.id, text: `${a.type} on ${a.activity_id} (${a.assistance.level}${a.first_try ? "" : ", retry"})` })),
      ...d.assessments.map((a) => ({ at: a.assessed_at, kind: "assessment", id: a.id, text: `${a.outcome} on ${a.activity_id}` })),
      ...d.reviews.map((r) => ({ at: r.performed_at, kind: "review", id: r.id, text: `${r.competency}: ${r.outcome}${r.hint_rung ? ` (rung ${r.hint_rung})` : ""}` })),
      ...(d.hints ?? []).map((h) => ({ at: h.given_at, kind: "hint", id: h.id, text: `rung ${h.rung}: ${h.summary}` })),
      ...(d.sessions ?? []).map((s) => ({ at: s.started_at, kind: "session_start", id: s.id, text: s.host ?? "session" })),
      ...(d.session_ends ?? []).map((e) => ({ at: e.ended_at, kind: "session_end", id: e.session_id, text: `${e.minutes} min, ${e.end_reason}` })),
    ].sort((a, b) => b.at.localeCompare(a.at));
    const shown = evs.slice(0, i.limit ?? TIMELINE_EVENTS);
    return { ...head, ...timeline(d, trials, states, now, i.weeks ?? 1), events: shown, ...(shown.length < evs.length ? { events_total: evs.length } : {}) };
  }
  const flagged = citesSuperseded(d.assessments, raw.supersededAttempts);
  const all = i.competency ? progressOf(d, i.competency, { now, trials, states }) : views.progress;
  const summary = !i.competency && all.length > FULL_DETAIL_MAX;
  const extras = extrasByCompetency(d, views, now);
  const rows = (summary ? all.slice(0, i.limit ?? SUMMARY_ROWS).map(summaryRow) : await withCurrency(ctx, d, all)).map((r) => ({ ...r, ...(summary ? extras.compact(r.competency) : extras.full(r.competency)) }));
  const changed = rows.some((r) => "evidence_changed" in r);
  return {
    ...head,
    ...(summary ? { detail: "summary" as const, hint: `One row per competency; pass competency for its full detail (mastery conditions, calibration, uncertainty, suggested next step).${rows.length < all.length ? ` Showing ${rows.length} of ${all.length}: pass limit (up to ${all.length}) for the rest.` : ""}`, competencies_total: all.length } : {}),
    competencies: rows,
    ...(summary ? {} : { practice: volumeOf(d, views, now) }),
    goals: activeGoals(d.goals).map((g) => ({ id: g.id, title: g.title, competencies: g.competencies, target_date: g.target_date ?? null })),
    rediscoveries: raw.rediscoverys.filter((r) => !i.competency || r.competencies.includes(i.competency)).map((r) => ({ id: r.id, title: r.title, novelty: r.novelty, competencies: r.competencies, reconstructed_at: r.reconstructed_at })),
    ...(flagged.size ? { cites_superseded: [...flagged] } : {}),
    ...(changed ? { note: "evidence_changed lists files edited since their latest assessment: that assessment is historical for them; ask for a re-check before reporting the current state" } : {}),
  };
}

/**
 * Detailed rows only: the files of each competency's latest assessment, re-hashed as chiron_resume does, so a progress
 * answer never presents work edited after it was assessed as if it were the assessed version.
 */
async function withCurrency(ctx: Ctx, d: Awaited<ReturnType<typeof loadStudy>>["d"], rows: ReturnType<typeof progressOf>) {
  const acts = new Map(d.activities.map((a) => [a.id, a]));
  const latest = new Map<string, (typeof d.assessments)[number]>();
  for (const a of [...effective(d.assessments)].sort((x, y) => x.assessed_at.localeCompare(y.assessed_at))) {
    for (const c of compsOf(acts.get(a.activity_id))) latest.set(c, a);
  }
  return Promise.all(rows.map(async (r) => {
    const a = latest.get(r.competency);
    if (!a?.artifacts?.length) return r;
    const views = await Promise.all(a.artifacts.map((ref) => viewArtifact(ctx.project, ref)));
    const changed = views.filter((v) => v.currency !== "current").map((v) => ({ path: v.path, currency: v.currency }));
    return changed.length ? { ...r, evidence_changed: { assessment_id: a.id, files: changed } } : r;
  }));
}

/**
 * Every record as one JSON line, oldest first: a portable event log (§16.3 export, ndjson). The log is complete:
 * superseded attempts stay in it, marked `superseded: true` next to the attempt_supersede record that withdrew them,
 * and assessments citing them carry `cites_superseded: true`, so a reader can replay the same exclusions.
 */
export async function exportEvents(ctx: Ctx, i: { since?: string | undefined; limit: number }) {
  const { raw } = await loadStudy(ctx);
  const withdrawn = raw.supersededAttempts;
  const allAttempts = (await listKind(ctx, "attempt")).records.map((a) => (withdrawn.has(a.id) ? { ...a, superseded: true } : a));
  const flagged = citesSuperseded(raw.assessments, withdrawn);
  const assessments = raw.assessments.map((a) => (flagged.has(a.id) ? { ...a, cites_superseded: true } : a));
  const at = (r: Record<string, unknown>) => String(r["submitted_at"] ?? r["assessed_at"] ?? r["performed_at"] ?? r["given_at"] ?? r["started_at"] ?? r["ended_at"] ?? r["closed_at"] ?? r["created_at"] ?? "");
  const kinds = { activity: raw.activitys, attempt: allAttempts, attempt_supersede: raw.attempt_supersedes, assessment: assessments, review: raw.reviews, rediscovery: raw.rediscoverys, goal: raw.goals, session: raw.sessions, session_end: raw.session_ends, item: raw.items, hint: raw.hints, activity_close: raw.activity_closes, lab: raw.labs, evidence: raw.evidences };
  const all = Object.entries(kinds).flatMap(([kind, rs]) => (rs as unknown as Record<string, unknown>[]).map((r) => ({ kind, at: at(r), r })));
  const since = i.since ? Date.parse(i.since) : -Infinity;
  const rows = all.filter((e) => Date.parse(e.at) >= since).sort((a, b) => a.at.localeCompare(b.at) || String(a.r["id"]).localeCompare(String(b.r["id"])));
  const page = rows.slice(0, i.limit);
  return { format: "ndjson" as const, count: page.length, truncated: rows.length > page.length, content: page.map((e) => JSON.stringify({ kind: e.kind, ...e.r })).join("\n"), problems: raw.problems };
}

/** The overview row for one competency: where it stands and what blocks it, without the explanations. */
function summaryRow(p: ReturnType<typeof progressOf>[number]) {
  return {
    competency: p.competency, status: p.status, level_reached: p.level_reached, level_status: p.level_status, lapsed: p.lapsed,
    ...(p.memory.due_at ? { due_at: p.memory.due_at } : {}),
    ...(p.blocked_by.length ? { blocked_by: p.blocked_by } : {}),
    ...(p.unresolved_misconceptions.length ? { open_misconceptions: p.unresolved_misconceptions.length } : {}),
    prerequisites: p.prerequisites, refs: p.refs,
  };
}
