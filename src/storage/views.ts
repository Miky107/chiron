import { calibrationReport, pendingFollowups } from "../domain/calibration.js";
import { activeGoals, band, memoryStates, trialsOf } from "../domain/memory.js";
import { progress as progressOf } from "../domain/progress.js";
import { timeline } from "../domain/timeline.js";
import { listKind, type Ctx } from "./records.js";
import { citesSuperseded, loadStudy } from "./study.js";

export type ProgressView = "competencies" | "calibration" | "timeline" | "scheduler";

/** chiron_progress: one read model, four views (§16.3). */
export async function progressView(ctx: Ctx, i: { competency?: string | undefined; view: ProgressView; limit?: number | undefined; weeks?: number | undefined }) {
  const { d, problems, raw } = await loadStudy(ctx);
  const now = ctx.rt.clock.now();
  const trials = trialsOf(d);
  const states = memoryStates(d, { now }, trials);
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
    return { ...head, band: band(trials), units: units.sort((a, b) => (a.due_at ?? "~").localeCompare(b.due_at ?? "~") || a.unit.localeCompare(b.unit)) };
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
    return { ...head, ...timeline(d, trials, states, now, i.weeks ?? 1), events: evs.slice(0, i.limit ?? 100) };
  }
  const flagged = citesSuperseded(d.assessments, raw.supersededAttempts);
  return {
    ...head, competencies: progressOf(d, i.competency, { now, trials, states }),
    goals: activeGoals(d.goals).map((g) => ({ id: g.id, title: g.title, competencies: g.competencies, target_date: g.target_date ?? null })),
    rediscoveries: raw.rediscoverys.filter((r) => !i.competency || r.competencies.includes(i.competency)).map((r) => ({ id: r.id, title: r.title, novelty: r.novelty, competencies: r.competencies, reconstructed_at: r.reconstructed_at })),
    ...(flagged.size ? { cites_superseded: [...flagged] } : {}),
  };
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
