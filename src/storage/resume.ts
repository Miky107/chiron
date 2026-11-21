import { iso } from "../core/clock.js";
import { paramsOf } from "../domain/difficulty.js";
import { DAY } from "../domain/evidence.js";
import { activeGoals, dueUnits } from "../domain/memory.js";
import { plan, REVIEW_MIN, type Entry } from "../domain/planner.js";
import { viewArtifact } from "./artifacts.js";
import { extrasByCompetency, standardsOf, volumeOf } from "./learner-view.js";
import { derivedViews } from "./memo.js";
import type { Ctx } from "./records.js";
import { lastActivityIn, loadStudy, openSessions } from "./study.js";

/** An open session idle this long is reported as interrupted; the next session_start closes it as inferred. */
const INTERRUPTED_MS = 6 * 3_600_000;
const LONG_ABSENCE_DAYS = 14;

const entry = (e: Entry) => ({ rule: e.rule, target: e.target, ...(e.activity_id ? { activity_id: e.activity_id } : {}), ...(e.item_id ? { item_id: e.item_id } : {}), ...(e.prompt_preview ? { prompt_preview: e.prompt_preview } : {}), est_min: e.est_min, reason: e.reason });

/**
 * Where the learner left off (design §14.3): the open session, the time since last study and what came due,
 * the planner's next step with alternatives, stale work listed apart (it never outranks due reviews), open
 * misconceptions per competency, files, and goals. After a long absence the opening line is neutral and the
 * plan is triaged (LEARNING_SCIENCE.md §3 and §15): no guilt, no "missed", just what fits.
 */
export async function resume(ctx: Ctx) {
  const { d, problems, raw } = await loadStudy(ctx);
  const now = ctx.rt.clock.now();
  const nowMs = now.getTime();
  const views = derivedViews(d, now);
  const { trials, states, progress: prog } = views;

  const times = [...trials.map((t) => t.t), ...d.attempts.map((a) => Date.parse(a.submitted_at)), ...(d.session_ends ?? []).map((e) => Date.parse(e.ended_at))].filter((t) => t <= nowMs);
  const last = times.length ? Math.max(...times) : undefined;
  const elapsed = last === undefined ? null : Math.floor((nowMs - last) / DAY);
  const due = dueUnits(states, now);
  const cameDue = last === undefined ? due : due.filter((s) => Date.parse(s.due_at!) > last);

  const open = openSessions(d).map((s) => {
    const idle = nowMs - lastActivityIn(d, s);
    return { id: s.id, started_at: s.started_at, ...(s.host ? { host: s.host } : {}), interrupted: idle > INTERRUPTED_MS, idle_min: Math.round(idle / 60_000) };
  });

  const next = plan(d, { now, horizon: "next" }, views);
  const nextEntries = next.blocks.flatMap((b) => b.entries).map(entry);
  const stale = next.deferred.filter((x) => x.deferred_reason === "stale").map((x) => ({ target: x.target, ...(x.activity_id ? { activity_id: x.activity_id } : {}), reason: x.reason, suggestion: "resume it, or close it with chiron_activity_close (abandoned or superseded)" }));
  const today = plan(d, { now, horizon: "today" }, views);
  const todayReviews = today.blocks.filter((b) => b.kind !== "opening_retrieval" && b.kind !== "closing_retrieval").flatMap((b) => b.entries).filter((e) => e.rule === "due_review" || e.rule === "requeue" || e.rule === "hypercorrect");

  let opening: string;
  if (elapsed === null) opening = "No study recorded yet.";
  else if (elapsed > LONG_ABSENCE_DAYS) {
    const mins = Math.round(today.est_min);
    opening = `Last session was ${elapsed} days ago. ${due.length} review${due.length === 1 ? " is" : "s are"} due; a ${mins}-minute session covers the ${todayReviews.length} most at risk.`;
  } else opening = elapsed === 0 ? `Last study was today. ${due.length} review${due.length === 1 ? "" : "s"} due.` : `Last study was ${elapsed} day${elapsed === 1 ? "" : "s"} ago. ${due.length} review${due.length === 1 ? "" : "s"} due.`;

  const misconceptions = prog.filter((p) => p.unresolved_misconceptions.length).map((p) => ({ competency: p.competency, tags: p.unresolved_misconceptions }));
  const extras = extrasByCompetency(d, views, now);
  const full = prog.map((p) => ({ competency: p.competency, ...extras.full(p.competency) }));
  const causes = full.filter((x) => "error_causes" in x).map((x) => ({ competency: x.competency, ...x.error_causes! }));
  // Where the target has moved or is being earned, capped so a large project stays compact.
  const difficulty = full.filter((x) => x.difficulty.target !== paramsOf(d.settings).start || x.difficulty.runs.successes || x.difficulty.runs.failures).slice(0, 20).map((x) => ({ competency: x.competency, ...x.difficulty }));
  const standards = standardsOf(d);
  const lastAttempt = d.attempts[d.attempts.length - 1];
  const lastAssessment = d.assessments[d.assessments.length - 1];
  const files = new Map<string, Awaited<ReturnType<typeof viewArtifact>>>();
  // Evidence (scans, PDFs, transcriptions) attached to the latest work, so a tutor resuming can read it back.
  const lastEvidence = raw.evidences[raw.evidences.length - 1];
  const recent = new Set([lastAttempt?.activity_id, lastAssessment?.activity_id, lastEvidence?.activity_id].filter((x): x is string => !!x));
  const recentAttempts = new Set(d.attempts.filter((a) => recent.has(a.activity_id)).map((a) => a.id));
  const evidence = raw.evidences.filter((e) => (e.activity_id && recent.has(e.activity_id)) || (e.attempt_id && recentAttempts.has(e.attempt_id)));
  for (const r of [...(lastAttempt?.artifacts ?? []), ...(lastAssessment?.artifacts ?? []), ...evidence.map((e) => e.artifact)]) files.set(r.path + r.sha256, await viewArtifact(ctx.project, r));
  const fallback = nextEntries.length ? undefined
    : lastAssessment?.next_steps[0] ? { source: "last_assessment", text: lastAssessment.next_steps[0].description }
    : { source: "none", text: "no activity yet: run a short diagnostic" };
  const first = nextEntries[0];

  return {
    project: { id: ctx.project.meta.id, name: ctx.project.meta.name, objective: ctx.project.meta.objective, root: ctx.project.root },
    opening,
    open_sessions: open,
    since_last: { last_study_at: last === undefined ? null : iso(new Date(last)), elapsed_days: elapsed, due_now: due.length, came_due_since: cameDue.length, est_review_min: due.length * REVIEW_MIN, plan_today_min: today.est_min },
    next: first ? { source: first.rule, text: first.activity_id ? `${first.target} (${first.activity_id})` : first.prompt_preview ?? first.target, reason: first.reason, entry: first } : fallback!,
    alternatives: nextEntries.slice(1, 3),
    ...(elapsed !== null && elapsed > LONG_ABSENCE_DAYS ? { triaged_today: { est_min: today.est_min, reviews: todayReviews.length, deferred: today.deferred.length, notes: today.notes } } : {}),
    ...(today.coverage ? { coverage: today.coverage } : {}),
    stale_activities: stale,
    // Leeches (§9.5): units that keep lapsing; the plan's reteach step rebuilds them.
    leeches: [...states.values()].filter((s) => s.kind === "competency" && s.leech_since).map((s) => ({ competency: s.competency, lapses: s.lapses, since: s.leech_since!, text: `${s.competency} keeps slipping; let's rebuild it rather than review it again` })),
    misconceptions,
    ...(causes.length ? { error_causes: causes } : {}),
    ...(difficulty.length ? { difficulty: { default_target: paramsOf(d.settings).start, scale: "0 worked example, same problem .. 4 full problem, far transfer; new items sit at or just above the target", competencies: difficulty } } : {}),
    practice: volumeOf(d, views, now),
    ...(standards.length ? { standards } : {}),
    unresolved_misconceptions: [...new Set(misconceptions.flatMap((m) => m.tags))],
    goals: activeGoals(d.goals).map((g) => ({ id: g.id, title: g.title, target_date: g.target_date ?? null, days_left: g.target_date ? Math.ceil((Date.parse(`${g.target_date}T00:00:00Z`) - nowMs) / DAY) : null })),
    last_attempt: lastAttempt ? { id: lastAttempt.id, activity_id: lastAttempt.activity_id, submitted_at: lastAttempt.submitted_at, assistance: lastAttempt.assistance, summary: lastAttempt.summary.slice(0, 500) } : null,
    last_assessment: lastAssessment ? { id: lastAssessment.id, activity_id: lastAssessment.activity_id, assessed_at: lastAssessment.assessed_at, outcome: lastAssessment.outcome, assistance: lastAssessment.assistance, summary: lastAssessment.summary, verified: lastAssessment.verified, unverified: lastAssessment.unverified, limitations: lastAssessment.limitations, changed_since_attempt: lastAssessment.changed_since_attempt } : null,
    evidence: evidence.map((e) => ({ id: e.id, kind: e.kind, path: e.artifact.path, ...(e.activity_id ? { activity_id: e.activity_id } : {}), ...(e.attempt_id ? { attempt_id: e.attempt_id } : {}), ...(e.transcription ? { transcription: { fidelity: e.transcription.fidelity, excerpt: e.transcription.text.slice(0, 300) } } : {}) })),
    files: [...files.values()].map((f) => ({ path: f.path, open_path: f.open_path, currency: f.currency, sha256: f.sha256, recoverable: f.recoverable })),
    note: "files with currency 'changed' differ from the version that was assessed; the assessment is historical for them",
    problems,
  };
}
