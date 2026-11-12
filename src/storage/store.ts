import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { z } from "zod";
import { parseDocument } from "yaml";
import { iso } from "../core/clock.js";
import { ChironError } from "../core/errors.js";
import { CHIRON_DIR, SCHEMAS, VERSION } from "../core/version.js";
import { progress as progressOf } from "../domain/progress.js";
import { reviewQueue, type DueItem } from "../domain/review.js";
import { compsOf, effective, groupBy } from "../domain/evidence.js";
import { validateActivity, validateAssessment, validateAttempt, validatePrerequisites, validateRediscovery, validateReview, worstAssistance } from "../domain/rules.js";
import {
  activitySchema, assessmentSchema, attemptSchema, competenciesFileSchema, rediscoverySchema, reviewSchema,
  type Activity, type ArtifactRef, type Assessment, type AssessmentBody, type Attempt, type Competency, type Rediscovery, type RediscoveryBody, type Review,
} from "../domain/schema.js";
import { viewArtifact, captureArtifact, type ArtifactSpec } from "./artifacts.js";
import { createTextExclusive, atomicWriteText, resolveInside, withLock } from "./fsafe.js";
import { newId, PREFIX } from "./ids.js";
import { audit, persist, type Ctx, type Kind, type Problem } from "./records.js";
import { loadState } from "./load.js";
import { attributionWarnings, checkResolved, deriveAttempt, deriveReview, reviewResult } from "./derive.js";
import { loadStudy } from "./study.js";
import { planNext, progressView, type ProgressView } from "./views.js";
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

/** Add or update one competency, preserving the user's comments and ordering in competencies.yaml. */
export async function upsertCompetency(ctx: Ctx, id: string, c: { name: string; description?: string | undefined; prerequisites?: string[] | undefined }) {
  const rel = `${CHIRON_DIR}/competencies.yaml`;
  const abs = await resolveInside(ctx.project.root, rel);
  return withLock(abs + ".lock", async () => {
    const text = await fs.readFile(abs, "utf8").catch(() => `schema: ${SCHEMAS.competencies}\ncompetencies: {}\n`);
    const doc = parseDocument(text, { schema: "core", uniqueKeys: true });
    if (doc.errors.length) throw new ChironError("CORRUPT_RECORD", `${rel}: invalid YAML (${doc.errors[0]!.message})`);
    if (doc.getIn(["schema"]) !== SCHEMAS.competencies) throw new ChironError("UNSUPPORTED_SCHEMA", `${rel}: unsupported schema`);
    const existed = doc.hasIn(["competencies", id]);
    doc.setIn(["competencies", id], doc.createNode({ name: c.name, ...(c.description ? { description: c.description } : {}), prerequisites: c.prerequisites ?? [] }));
    const out = doc.toString({ lineWidth: 0 });
    const next = validateRecord(competenciesFileSchema, parseDocument(out, { schema: "core" }).toJS(), rel, SCHEMAS.competencies).competencies;
    validatePrerequisites(next);
    const undefinedPrereqs = (c.prerequisites ?? []).filter((p) => !next[p]);
    await atomicWriteText(abs, out);
    await audit(ctx, existed ? "competency.update" : "competency.create", id);
    return { competency: id, created: !existed, ...(undefinedPrereqs.length ? { warnings: [`prerequisites not yet defined: ${undefinedPrereqs.join(", ")} (define them so progress can check them)`] } : {}) };
  });
}

const now = (ctx: Ctx) => iso(ctx.rt.clock.now());
/** Learner-supplied times may not lie in the future: a future date could fake a spacing delay. */
const SKEW_MS = 5 * 60_000;
function notFuture(ctx: Ctx, at: string | undefined, what: string): void {
  if (at && Date.parse(at) > ctx.rt.clock.now().getTime() + SKEW_MS) throw new ChironError("INVALID_INPUT", `${what} is in the future: ${at}`);
}
const need = <T>(x: T | undefined, what: string): T => { if (x === undefined) throw new ChironError("NOT_FOUND", `${what} not found`); return x; };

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
  return { activity, status: statusIndex(d)(id), attempts, assessments, problems: d.problems };
}

// ───────── attempts ─────────
export interface AttemptInput extends Omit<Attempt, "schema" | "id" | "project_id" | "created_at" | "artifacts" | "status" | "hint_max_rung" | "first_try"> {
  artifacts: ArtifactSpec[]; hint_max_rung?: number | undefined; bottom_out?: boolean | undefined;
}
export async function recordAttempt(ctx: Ctx, i: AttemptInput) {
  validateAttempt(i);
  notFuture(ctx, i.submitted_at, "submitted_at");
  notFuture(ctx, i.started_at, "started_at");
  const d = await loadAll(ctx, ["activity", "attempt", "hint", "session", "item"]);
  need(d.activities.find((a) => a.id === i.activity_id), `activity ${i.activity_id}`);
  if (i.session_id) need(d.sessions.find((s) => s.id === i.session_id), `session ${i.session_id}`);
  if (i.item_id) need(d.items.find((x) => x.id === i.item_id), `item ${i.item_id}`);
  if (i.client_ref) {
    const dup = d.attempts.find((a) => a.activity_id === i.activity_id && a.client_ref === i.client_ref);
    if (dup) return { created: false, attempt: dup, attempt_id: dup.id, assistance: { level: dup.assistance.level, derived_from_hints: dup.assistance.derived_from_hints }, hint_max_rung: dup.hint_max_rung, warnings: [] };
  }
  const der = deriveAttempt(i, d.attempts, d.hints, ctx.project.meta.settings);
  const artifacts: ArtifactRef[] = [];
  for (const s of i.artifacts) artifacts.push(await captureArtifact(ctx.rt, ctx.project, s));
  const { artifacts: _specs, bottom_out: _b, hint_max_rung: _r, ...rest } = i;
  const rec: Attempt = {
    schema: SCHEMAS.attempt, id: newId(PREFIX.attempt, ctx.rt.clock), project_id: ctx.project.meta.id, created_at: now(ctx), status: "submitted", artifacts, ...rest,
    assistance: { ...i.assistance, level: der.level, derived_from_hints: der.derived_from_hints }, hint_max_rung: der.rung, first_try: der.first_try,
  };
  const saved = await persist(ctx, "attempt", rec);
  const warnings = [...der.warnings];
  if (!i.self_assessment?.confidence_pct && der.first_try) warnings.push("no confidence recorded: ask the learner how sure they are (0-100) before giving feedback");
  return {
    created: true, attempt: saved, attempt_id: saved.id, assistance: { level: der.level, derived_from_hints: der.derived_from_hints }, hint_max_rung: der.rung, first_try: der.first_try,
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
export interface ReviewInput extends Omit<Review, "schema" | "id" | "project_id" | "created_at" | "artifacts" | "hint_rung" | "easy_accepted"> {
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
  if (i.item_id) {
    const it = need(d.items.find((x) => x.id === i.item_id), `item ${i.item_id}`);
    if (it.competency !== i.competency) throw new ChironError("INVALID_INPUT", `item ${it.id} belongs to competency ${it.competency}`);
  }
  if (i.assistance === "generated" && i.outcome !== "forgot") validateReview(i);
  const der = deriveReview(i, d.reviews, d.hints);
  const artifacts: ArtifactRef[] = [];
  for (const s of i.artifacts) artifacts.push(await captureArtifact(ctx.rt, ctx.project, s));
  const { artifacts: _s, accept_easy: _e, ...rest } = i;
  const rec = { schema: SCHEMAS.review, id: newId(PREFIX.review, ctx.rt.clock), project_id: ctx.project.meta.id, created_at: now(ctx), artifacts, ...rest, outcome: der.outcome, assistance: der.assistance, hint_rung: der.hint_rung, easy_accepted: der.easy_accepted } as Review;
  const review = await persist(ctx, "review", rec);
  const after = await loadStudy(ctx);
  const next = reviewQueue(after.d, ctx.rt.clock.now(), true).find((q) => q.competency === review.competency);
  return {
    created: true, review, ...reviewResult(after.d, review, ctx.rt.clock.now()), warnings: der.warnings,
    next_review: next ? { due_at: next.due_at, review_step: next.review_step } : null,
  };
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
export async function getReviewQueue(ctx: Ctx, includeNotDue: boolean): Promise<{ due: DueItem[]; problems: Problem[] }> {
  const d = await loadAll(ctx, ["activity", "assessment", "review"]);
  return { due: reviewQueue(d, ctx.rt.clock.now(), includeNotDue), problems: d.problems };
}

export async function resume(ctx: Ctx) {
  const [d, competencies] = await Promise.all([loadAll(ctx), readCompetencies(ctx)]);
  const prog = progressOf({ ...d, competencies });
  const due = reviewQueue(d, ctx.rt.clock.now());
  const lastAttempt = d.attempts[d.attempts.length - 1];
  const lastAssessment = d.assessments[d.assessments.length - 1];
  const statusOf = statusIndex(d);
  const open = d.activities.filter((a) => statusOf(a.id) === "open");
  const files = new Map<string, Awaited<ReturnType<typeof viewArtifact>>>();
  for (const r of [...(lastAttempt?.artifacts ?? []), ...(lastAssessment?.artifacts ?? [])]) files.set(r.path + r.sha256, await viewArtifact(ctx.project, r));
  const unresolved = [...new Set(prog.flatMap((p) => p.unresolved_misconceptions))];
  // Bug 4: the next step comes from the planner, so a due review outranks an open activity.
  const { plan: p, first } = await planNext(ctx);
  let next: { source: string; text: string; reason?: string };
  if (first) next = { source: first.rule, text: first.activity_id ? `${first.target} (${first.activity_id})` : first.prompt_preview ?? first.target, reason: first.reason };
  else if (lastAssessment?.next_steps[0]) next = { source: "last_assessment", text: lastAssessment.next_steps[0].description };
  else if (prog.length) { const q = prog.find((x) => !x.mastery_claim_supported) ?? prog[0]!; next = { source: "progress", text: `${q.competency}: ${q.suggested_next} (${q.rationale})` }; }
  else next = { source: "none", text: "no activity yet: run a short diagnostic" };
  return {
    project: { id: ctx.project.meta.id, name: ctx.project.meta.name, objective: ctx.project.meta.objective, root: ctx.project.root },
    last_attempt: lastAttempt ? { id: lastAttempt.id, activity_id: lastAttempt.activity_id, submitted_at: lastAttempt.submitted_at, assistance: lastAttempt.assistance, summary: lastAttempt.summary.slice(0, 500) } : null,
    last_assessment: lastAssessment ? { id: lastAssessment.id, activity_id: lastAssessment.activity_id, assessed_at: lastAssessment.assessed_at, outcome: lastAssessment.outcome, assistance: lastAssessment.assistance, summary: lastAssessment.summary, verified: lastAssessment.verified, unverified: lastAssessment.unverified, limitations: lastAssessment.limitations, changed_since_attempt: lastAssessment.changed_since_attempt } : null,
    open_activities: open.map((a) => ({ id: a.id, title: a.title, role: a.role, challenge_file: a.challenge_file })),
    unresolved_misconceptions: unresolved,
    competencies: prog.map((p) => ({ competency: p.competency, level_reached: p.level_reached, level_status: p.level_status, mastery_claim_supported: p.mastery_claim_supported, blocked_by: p.blocked_by, suggested_next: p.suggested_next })),
    reviews_due: due,
    next: next,
    plan: { blocks: p.blocks, deferred: p.deferred, notes: p.notes },
    files: [...files.values()].map((f) => ({ path: f.path, open_path: f.open_path, currency: f.currency, sha256: f.sha256, recoverable: f.recoverable })),
    note: "files with currency 'changed' differ from the version that was assessed; the assessment is historical for them",
    problems: d.problems,
  };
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
  };
}
