import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { z } from "zod";
import { iso } from "../core/clock.js";
import { ChironError } from "../core/errors.js";
import { CHIRON_DIR, SCHEMAS, VERSION } from "../core/version.js";
import { progress as progressOf } from "../domain/progress.js";
import { compsOf, effective, groupBy } from "../domain/evidence.js";
import { validateActivity, validateAssessment, validateAttempt, validateRediscovery, validateReview, worstAssistance } from "../domain/rules.js";
import {
  activitySchema, assessmentSchema, attemptSchema, competenciesFileSchema, rediscoverySchema, reviewSchema,
  type Activity, type ArtifactRef, type Assessment, type AssessmentBody, type Attempt, type Competency, type Rediscovery, type RediscoveryBody, type Review,
} from "../domain/schema.js";
import { viewArtifact, captureArtifact, type ArtifactSpec } from "./artifacts.js";
import { createTextExclusive, resolveInside } from "./fsafe.js";
import { newId, PREFIX } from "./ids.js";
import { persist, type Ctx, type Kind, type Problem } from "./records.js";
import { loadState } from "./load.js";
import { attributionWarnings, checkResolved, deriveAttempt, deriveReview, guessCap, referenceCopy, reviewResult } from "./derive.js";
import { isOverTime, limitOf } from "../domain/timing.js";
import { artifactTexts, referencesFor } from "./provenance.js";
import { loadStudy } from "./study.js";
import { progressView, type ProgressView } from "./views.js";
import type { Project, Runtime } from "./project.js";
import { readYamlFile, stringifyYaml, validateRecord } from "./yaml.js";

export type { Ctx, Problem } from "./records.js";
/** Read only the record kinds an operation needs, under the names the read models use. */
async function loadAll(ctx: Ctx, only?: Kind[]) {
  const st = await loadState(ctx, only);
  return { ...st, activities: st.activitys, rediscoveries: st.rediscoverys };
}

export async function readCompetencies(ctx: Ctx): Promise<Record<string, Competency>> {
  const rel = `${CHIRON_DIR}/competencies.yaml`;
  try {
    const f = validateRecord(competenciesFileSchema, await readYamlFile(await resolveInside(ctx.project.root, rel), rel), rel, SCHEMAS.competencies);
    return f.competencies;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw e;
  }
}

export { upsertCompetency, upsertCompetencies } from "./competencies.js";

const now = (ctx: Ctx) => iso(ctx.rt.clock.now());
/** Learner-supplied times may not lie in the future: a future date could fake a spacing delay. */
const SKEW_MS = 5 * 60_000;
function notFuture(ctx: Ctx, at: string | undefined, what: string): void {
  if (at && Date.parse(at) > ctx.rt.clock.now().getTime() + SKEW_MS) throw new ChironError("INVALID_INPUT", `${what} is in the future: ${at}`);
}
const need = <T>(x: T | undefined, what: string, hint?: string): T => { if (x === undefined) throw new ChironError("NOT_FOUND", `${what} not found`, hint); return x; };

// ───────── activities ─────────
export async function createActivity(ctx: Ctx, i: Omit<Activity, "schema" | "id" | "project_id" | "created_at">) {
  validateActivity(i);
  const all = await loadAll(ctx, ["activity"]);
  for (const ref of [i.relations.transfer_of, i.relations.follows]) if (ref) need(all.activities.find((a) => a.id === ref), `related activity ${ref}`);
  if (i.challenge_file) {
    const abs = await resolveInside(ctx.project.root, i.challenge_file);
    if (!(await fs.stat(abs).then((s) => s.isFile(), () => false))) throw new ChironError("NOT_FOUND", `challenge_file does not exist: ${i.challenge_file}`, "Write the short challenge file first, then reference it.");
  }
  const known = await readCompetencies(ctx);
  const warnings = i.competencies.filter((c) => !known[c]).map((c) => `competency "${c}" is not in ${CHIRON_DIR}/competencies.yaml (add it with chiron_competency_upsert)`);
  const rec: Activity = { schema: SCHEMAS.activity, id: newId(PREFIX.activity, ctx.rt.clock), project_id: ctx.project.meta.id, created_at: now(ctx), ...i };
  const saved = await persist(ctx, "activity", rec);
  return { created: true, activity: saved, ...(warnings.length ? { warnings } : {}) };
}

type ActivityStatus = "open" | "attempted" | "assessed";
/** O(attempts + assessments) once; each lookup is O(1). */
function statusIndex(d: { attempts: Attempt[]; assessments: Assessment[] }): (id: string) => ActivityStatus {
  const assessed = new Set(d.assessments.map((a) => a.activity_id));
  const attempted = new Set(d.attempts.map((a) => a.activity_id));
  return (id) => (assessed.has(id) ? "assessed" : attempted.has(id) ? "attempted" : "open");
}

export async function listActivities(ctx: Ctx, f: { competency?: string | undefined; status?: ActivityStatus | undefined; limit: number }) {
  const d = await loadAll(ctx);
  const statusOf = statusIndex(d);
  let rows = d.activities.map((a) => ({ id: a.id, title: a.title, kind: a.kind, role: a.role, scaffold: a.scaffold, competencies: a.competencies, status: statusOf(a.id), created_at: a.created_at, challenge_file: a.challenge_file }));
  if (f.competency) rows = rows.filter((r) => r.competencies.includes(f.competency!));
  if (f.status) rows = rows.filter((r) => r.status === f.status);
  rows.reverse();
  return { total: rows.length, activities: rows.slice(0, f.limit), problems: d.problems };
}

async function viewAll(ctx: Ctx, refs: ArtifactRef[]) { return Promise.all(refs.map((r) => viewArtifact(ctx.project, r))); }

export async function getActivity(ctx: Ctx, id: string) {
  const d = await loadAll(ctx);
  const activity = need(d.activities.find((a) => a.id === id), `activity ${id}`);
  const attempts = await Promise.all(d.attempts.filter((a) => a.activity_id === id).map(async (a) => ({ ...a, artifacts: await viewAll(ctx, a.artifacts) })));
  const assessments = await Promise.all(d.assessments.filter((a) => a.activity_id === id).map(async (a) => ({ ...a, artifacts: await viewAll(ctx, a.artifacts) })));
  const mine = new Set(attempts.map((a) => a.id));
  const evidence = await Promise.all(d.evidences.filter((e) => e.activity_id === id || (e.attempt_id && mine.has(e.attempt_id))).map(async (e) => ({ ...e, artifact: (await viewAll(ctx, [e.artifact]))[0]! })));
  return { activity, status: statusIndex(d)(id), attempts, assessments, evidence, problems: d.problems };
}

// ───────── attempts ─────────
export interface AttemptInput extends Omit<Attempt, "schema" | "id" | "project_id" | "created_at" | "artifacts" | "status" | "hint_max_rung" | "first_try" | "over_time"> {
  artifacts: ArtifactSpec[]; hint_max_rung?: number | undefined; bottom_out?: boolean | undefined;
}
export async function recordAttempt(ctx: Ctx, i: AttemptInput) {
  validateAttempt(i);
  notFuture(ctx, i.submitted_at, "submitted_at");
  notFuture(ctx, i.started_at, "started_at");
  const d = await loadAll(ctx, ["activity", "attempt", "hint", "session", "item"]);
  const activity = need(d.activities.find((a) => a.id === i.activity_id), `activity ${i.activity_id}`, i.activity_id.startsWith(`${PREFIX.item}_`) ? "item ids go in item_id; create an activity for the work first with chiron_activity_create" : undefined);
  if (i.session_id) need(d.sessions.find((s) => s.id === i.session_id), `session ${i.session_id}`);
  const item = i.item_id ? need(d.items.find((x) => x.id === i.item_id), `item ${i.item_id}`) : undefined;
  if (i.client_ref) {
    const dup = d.attempts.find((a) => a.activity_id === i.activity_id && a.client_ref === i.client_ref);
    if (dup) return { created: false, attempt: dup, attempt_id: dup.id, assistance: { level: dup.assistance.level, derived_from_hints: dup.assistance.derived_from_hints }, hint_max_rung: dup.hint_max_rung, warnings: [] };
  }
  const der = deriveAttempt(i, d.attempts, d.hints, ctx.project.meta.settings);
  const artifacts: ArtifactRef[] = [];
  for (const s of i.artifacts) artifacts.push(await captureArtifact(ctx.rt, ctx.project, s));
  const { artifacts: _specs, bottom_out: _b, hint_max_rung: _r, ...rest } = i;
  const limit = limitOf(i.time_limit_s, item?.time_limit_s, activity.time_limit_s);
  const timing = { ...(limit !== undefined ? { time_limit_s: limit } : {}), ...(limit !== undefined && i.elapsed_s !== undefined ? { over_time: isOverTime(i.elapsed_s, limit) } : {}) };
  // An agent-written reference (item key or lab reference file) found verbatim in the work caps the label at generated.
  const references = await referencesFor(ctx, d.items, activity, item, artifacts);
  const copied = referenceCopy(references, references.length ? [i.summary, ...(await artifactTexts(ctx, artifacts))] : [], der.level);
  const level = copied ?? der.level;
  const notes = copied ? [i.assistance.notes, "contains an agent-written reference verbatim"].filter(Boolean).join("; ").slice(0, 1000) : i.assistance.notes;
  const rec: Attempt = {
    schema: SCHEMAS.attempt, id: newId(PREFIX.attempt, ctx.rt.clock), project_id: ctx.project.meta.id, created_at: now(ctx), status: "submitted", artifacts, ...rest, ...timing,
    assistance: { ...i.assistance, level, derived_from_hints: der.derived_from_hints, ...(notes ? { notes } : {}) }, hint_max_rung: der.rung, first_try: der.first_try,
  };
  const saved = await persist(ctx, "attempt", rec);
  const warnings = [...der.warnings];
  if (i.assistance.evidence === "user_reported" && !i.assistance.notes?.trim()) warnings.push("assistance_evidence user_reported without assistance_notes: quote what the learner said about the help they used, or record unknown/unknown");
  if (timing.over_time) warnings.push(`over the time limit (${i.elapsed_s}s of ${limit}s): a correct answer is graded at most Hard, whatever the assessment says`);
  if (copied) warnings.push(`the work contains an agent-written reference solution verbatim, so it is recorded as generated, not ${der.level}: it cannot support an independent level. Tell the learner plainly, and offer a fresh variant to solve unaided`);
  if (!i.self_assessment?.confidence_pct && der.first_try) warnings.push("no confidence recorded: ask the learner how sure they are (0-100) now, and give no verdict or feedback until they answer");
  return {
    created: true, attempt: saved, attempt_id: saved.id, assistance: { level, derived_from_hints: der.derived_from_hints }, ...(copied ? { matches_reference: true } : {}), hint_max_rung: der.rung, first_try: der.first_try,
    warnings, not_recoverable: artifacts.filter((a) => !a.snapshot && !a.git_commit).map((a) => a.path),
  };
}


export async function getAttempt(ctx: Ctx, id: string) {
  const d = await loadAll(ctx, ["attempt", "assessment"]);
  const a = need(d.attempts.find((x) => x.id === id), `attempt ${id}`);
  return { attempt: { ...a, artifacts: await viewAll(ctx, a.artifacts) }, assessments: d.assessments.filter((x) => x.attempt_ids.includes(id)).map((x) => ({ id: x.id, assessed_at: x.assessed_at, outcome: x.outcome })) };
}

// ───────── assessments (append-only) ─────────
export interface AssessmentInput { activity_id: string; attempt_ids: string[]; supersedes?: string | undefined; artifacts?: ArtifactSpec[] | undefined; preserve?: boolean | undefined; body: AssessmentBody }
export async function recordAssessment(ctx: Ctx, i: AssessmentInput) {
  const d = await loadAll(ctx, ["activity", "attempt", "assessment", "review", "evidence"]);
  const activity = need(d.activities.find((a) => a.id === i.activity_id), `activity ${i.activity_id}`);
  if (new Set(i.attempt_ids).size !== i.attempt_ids.length) throw new ChironError("INVALID_INPUT", "attempt_ids contains duplicates");
  const attempts = i.attempt_ids.map((id) => {
    const a = need(d.attempts.find((x) => x.id === id), `attempt ${id}`);
    if (a.activity_id !== i.activity_id) throw new ChironError("INVALID_INPUT", `attempt ${id} belongs to another activity`);
    return a;
  });
  if (i.supersedes) {
    const s = need(d.assessments.find((x) => x.id === i.supersedes), `assessment ${i.supersedes}`);
    if (s.activity_id !== i.activity_id) throw new ChironError("INVALID_INPUT", "supersedes must reference an assessment of the same activity");
    const rev = d.assessments.find((x) => x.supersedes === s.id);
    if (rev) throw new ChironError("INVALID_INPUT", `assessment ${s.id} was already revised by ${rev.id}`, `Supersede ${rev.id} instead.`);
    const missing = s.attempt_ids.filter((id) => !i.attempt_ids.includes(id));
    if (missing.length) throw new ChironError("INVALID_INPUT", `a revision must cover the attempts it replaces; missing ${missing.join(", ")}`);
  }
  checkResolved(i.body.resolved_misconceptions, activity, d.assessments, d.activities, d.reviews);
  const warnings = attributionWarnings(i.body, activity);
  const unread = d.evidences.filter((e) => e.attempt_id && i.attempt_ids.includes(e.attempt_id) && e.transcription?.unreadable_regions.length);
  if (i.body.readability === "full" && unread.length) warnings.push(`readability is full, but evidence ${unread.map((e) => e.id).join(", ")} lists unreadable regions: say what could not be read`);
  const assistance = worstAssistance(attempts.map((a) => a.assistance.level));
  validateAssessment(i.body, { assistance, activity });
  guessCap(i.body, attempts);

  // Pin the version actually assessed: explicit files, else the current state of the attempt's own files.
  const specs: ArtifactSpec[] = i.artifacts && i.artifacts.length ? i.artifacts : attempts.flatMap((a) => a.artifacts.map((r) => ({ path: r.path, allow_external: r.external, accept_unverified: true })));
  const artifacts: ArtifactRef[] = [];
  const changed: string[] = [];
  for (const s of specs) {
    try {
      const ref = await captureArtifact(ctx.rt, ctx.project, { ...s, preserve: i.preserve ?? s.preserve });
      artifacts.push(ref);
      const prev = attempts.flatMap((a) => a.artifacts).find((r) => r.path === ref.path);
      if (prev && prev.sha256 !== ref.sha256) changed.push(ref.path);
    } catch (e) {
      if (e instanceof ChironError && e.code === "NOT_FOUND") changed.push(`${s.path} (missing)`);
      // An attempt's own file outside the project, on a server that reads only project files: assess without it rather than refuse.
      else if (e instanceof ChironError && e.code === "EXTERNAL_NOT_ALLOWED" && !i.artifacts?.length) warnings.push(`${s.path} is outside the project and was not read here, so this assessment does not pin it`);
      else throw e;
    }
  }
  const rec: Assessment = {
    ...i.body, schema: SCHEMAS.assessment, id: newId(PREFIX.assessment, ctx.rt.clock), project_id: ctx.project.meta.id, activity_id: i.activity_id,
    attempt_ids: i.attempt_ids, ...(i.supersedes ? { supersedes: i.supersedes } : {}), assessed_at: now(ctx), assistance, artifacts, changed_since_attempt: changed, tool_version: VERSION,
  };
  const saved = await persist(ctx, "assessment", rec);
  return {
    created: true, assessment: saved, assistance_applied: assistance, warnings,
    not_recoverable: artifacts.filter((a) => !a.snapshot && !a.git_commit).map((a) => a.path),
    ...(changed.length ? { note: "files differ from what the attempt recorded; this assessment is tied to the hashes listed in artifacts" } : {}),
  };
}

// ───────── reviews / rediscoveries ─────────
export interface ReviewInput extends Omit<Review, "schema" | "id" | "project_id" | "created_at" | "artifacts" | "hint_rung" | "easy_accepted" | "over_time"> {
  artifacts: ArtifactSpec[]; hint_rung?: number | undefined; accept_easy?: boolean | undefined;
}
export async function recordReview(ctx: Ctx, i: ReviewInput) {
  notFuture(ctx, i.performed_at, "performed_at");
  const [d, comps] = await Promise.all([loadAll(ctx, ["activity", "review", "hint", "session", "item"]), readCompetencies(ctx)]);
  if (i.activity_id) {
    const a = need(d.activities.find((x) => x.id === i.activity_id), `activity ${i.activity_id}`);
    if (!compsOf(a).includes(i.competency)) throw new ChironError("INVALID_INPUT", `activity ${a.id} does not cover competency ${i.competency}`);
  }
  if (!comps[i.competency] && !d.activities.some((a) => compsOf(a).includes(i.competency))) {
    throw new ChironError("NOT_FOUND", `unknown competency ${i.competency}`, "Review a competency that has been defined or practised; check chiron_plan for exact names.");
  }
  if (i.session_id) need(d.sessions.find((s) => s.id === i.session_id), `session ${i.session_id}`);
  const it = i.item_id ? need(d.items.find((x) => x.id === i.item_id), `item ${i.item_id}`) : undefined;
  if (it && it.competency !== i.competency) throw new ChironError("INVALID_INPUT", `item ${it.id} belongs to competency ${it.competency}`);
  if (i.assistance === "generated" && i.outcome !== "forgot") validateReview(i);
  const limit = limitOf(i.time_limit_s, it?.time_limit_s, d.activities.find((a) => a.id === i.activity_id)?.time_limit_s);
  const over = limit !== undefined && i.latency_s !== undefined ? isOverTime(i.latency_s, limit) : undefined;
  const der = deriveReview({ ...i, over_time: over }, d.reviews, d.hints);
  const artifacts: ArtifactRef[] = [];
  for (const s of i.artifacts) artifacts.push(await captureArtifact(ctx.rt, ctx.project, s));
  const { artifacts: _s, accept_easy: _e, ...rest } = i;
  const rec = { schema: SCHEMAS.review, id: newId(PREFIX.review, ctx.rt.clock), project_id: ctx.project.meta.id, created_at: now(ctx), artifacts, ...rest, ...(limit !== undefined ? { time_limit_s: limit } : {}), ...(over !== undefined ? { over_time: over } : {}), outcome: der.outcome, assistance: der.assistance, hint_rung: der.hint_rung, easy_accepted: der.easy_accepted } as Review;
  const review = await persist(ctx, "review", rec);
  const after = await loadStudy(ctx);
  return { created: true, review, ...reviewResult(after.d, review, ctx.rt.clock.now()), warnings: der.warnings };
}

export interface RediscoveryInput { body: RediscoveryBody; artifacts: ArtifactSpec[] }
export async function recordRediscovery(ctx: Ctx, i: RediscoveryInput) {
  validateRediscovery(i.body);
  const d = await loadAll(ctx, ["activity"]);
  if (i.body.activity_id) need(d.activities.find((a) => a.id === i.body.activity_id), `activity ${i.body.activity_id}`);
  const artifacts: ArtifactRef[] = [];
  for (const s of i.artifacts) artifacts.push(await captureArtifact(ctx.rt, ctx.project, s));
  const rec: Rediscovery = { ...i.body, schema: SCHEMAS.rediscovery, id: newId(PREFIX.rediscovery, ctx.rt.clock), project_id: ctx.project.meta.id, created_at: now(ctx), artifacts, tool_version: VERSION };
  return { created: true, rediscovery: await persist(ctx, "rediscovery", rec), notice: "A rediscovery is a record of reconstruction, never a publishable research result." };
}

// ───────── read models ─────────
export async function getProgress(ctx: Ctx, competency?: string, view: ProgressView = "competencies", limit?: number) {
  return progressView(ctx, { competency, view, limit });
}

export async function exportSummary(ctx: Ctx): Promise<{ format: "markdown"; content: string }> {
  const [d, comps] = await Promise.all([loadAll(ctx), readCompetencies(ctx)]);
  const prog = progressOf({ ...d, competencies: comps });
  const L: string[] = [];
  L.push(`# ${ctx.project.meta.name}`, "", `Objective: ${ctx.project.meta.objective}`, `Project id: ${ctx.project.meta.id}`, `Generated: ${now(ctx)} by chiron ${VERSION}`, "");
  L.push("## Competencies (evidence-based, no scores)", "");
  const yn = (b: boolean) => (b ? "yes" : "no");
  for (const p of prog) {
    L.push(`- **${comps[p.competency]?.name ?? p.competency}** — level: ${p.level_reached} (${p.level_status}); independence: ${yn(p.independence_confirmed)}; retention: ${yn(p.retention_confirmed)}; mastery claim supported: ${yn(p.mastery_claim_supported)}; evidence: ${p.evidence_count}; unresolved: ${p.unresolved_misconceptions.join(", ") || "none"}`);
    if (p.blocked_by.length) L.push(`  - blocked by prerequisites: ${p.blocked_by.join(", ")}`);
    if (p.evidence_count) L.push(`  - suggested next: ${p.suggested_next}`);
  }
  if (!prog.length) L.push("_No evidence yet._");
  L.push("", "## Activities", "");
  const attemptsOf = groupBy(d.attempts, (x) => [x.activity_id]);
  const assessmentsOf = groupBy(d.assessments, (x) => [x.activity_id]);
  for (const a of d.activities) {
    L.push(`### ${a.title} (${a.id})`, `- kind/role/scaffold: ${a.kind}/${a.role}/${a.scaffold}; goal: ${a.goal}; success condition: ${a.success_condition}`);
    for (const t of attemptsOf.get(a.id) ?? []) L.push(`- attempt ${t.id} at ${t.submitted_at}: assistance **${t.assistance.level}** (${t.assistance.evidence}${t.assistance.hints !== undefined ? `, ${t.assistance.hints} hint(s)` : ""})${t.self_assessment?.confidence_pct !== undefined ? `; self-rated confidence ${t.self_assessment.confidence_pct}%` : ""}; files: ${t.artifacts.map((r) => `${r.path}@${r.sha256.slice(0, 12)}`).join(", ") || "none"}`);
    for (const s of assessmentsOf.get(a.id) ?? []) {
      L.push(`- assessment ${s.id} at ${s.assessed_at}${s.supersedes ? ` (supersedes ${s.supersedes})` : ""}: **${s.outcome}** (confidence ${s.confidence}, assistance ${s.assistance}); files: ${s.artifacts.map((r) => `${r.path}@${r.sha256.slice(0, 12)}`).join(", ") || "none"}`);
      if (s.level_demonstrated) L.push(`  - level demonstrated: ${s.level_demonstrated}`);
      for (const m of s.misconceptions) L.push(`  - misconception \`${m.tag}\`: ${m.description}`);
      if (s.resolved_misconceptions.length) L.push(`  - resolved: ${s.resolved_misconceptions.join(", ")}`);
      L.push(`  - feedback: ${s.feedback}`);
      for (const n of s.next_steps) L.push(`  - next (${n.type}): ${n.description}`);
      L.push(`  - verified: ${s.verified.join("; ") || "—"}`, `  - unverified: ${s.unverified.join("; ") || "—"}`, `  - limitations: ${s.limitations.join("; ") || "—"}`);
    }
    L.push("");
  }
  if (d.reviews.length) {
    L.push("## Spaced reviews", "");
    for (const [c, rs] of groupBy(d.reviews, (r) => [r.competency])) {
      const n = (o: string) => rs.filter((r) => r.outcome === o).length;
      L.push(`- ${comps[c]?.name ?? c}: ${rs.length} review(s): ${n("recalled")} recalled, ${n("partial")} partial, ${n("forgot")} forgot; last ${rs.map((r) => r.performed_at).sort().at(-1)}`);
    }
    L.push("");
  }
  if (d.rediscoveries.length) {
    L.push("## Rediscoveries", "");
    for (const r of d.rediscoveries) L.push(`- ${r.title} (${r.id}): novelty status **${r.novelty}** — ${r.novelty_rationale}`);
  }
  return { format: "markdown", content: L.join("\n") + "\n" };
}

export async function projectStatus(ctx: Ctx) {
  const d = await loadAll(ctx);
  const comps = await readCompetencies(ctx);
  return {
    project: { id: ctx.project.meta.id, name: ctx.project.meta.name, objective: ctx.project.meta.objective, root: ctx.project.root, created_at: ctx.project.meta.created_at },
    counts: { activities: d.activities.length, attempts: d.attempts.length, assessments: d.assessments.length, reviews: d.reviews.length, rediscoveries: d.rediscoveries.length, competencies: Object.keys(comps).length },
    problems: d.problems,
    ...(ctx.rt.clock.simulated ? { simulated_clock: { started_at: ctx.rt.clock.simulated, now: iso(ctx.rt.clock.now()), note: "CHIRON_NOW is set: records carry simulated time" } } : {}),
  };
}
