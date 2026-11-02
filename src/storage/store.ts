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
import type { Project, Runtime } from "./project.js";
import { readYamlFile, stringifyYaml, validateRecord } from "./yaml.js";

export interface Ctx { rt: Runtime; project: Project }

type Kind = "activity" | "attempt" | "assessment" | "review" | "rediscovery";
const KINDS = {
  activity: { dir: "activities", schema: activitySchema, tag: SCHEMAS.activity },
  attempt: { dir: "attempts", schema: attemptSchema, tag: SCHEMAS.attempt },
  assessment: { dir: "assessments", schema: assessmentSchema, tag: SCHEMAS.assessment },
  review: { dir: "reviews", schema: reviewSchema, tag: SCHEMAS.review },
  rediscovery: { dir: "rediscoveries", schema: rediscoverySchema, tag: SCHEMAS.rediscovery },
} as const;

export interface Problem { file: string; code: string; message: string }

async function audit(ctx: Ctx, action: string, id: string): Promise<void> {
  const line = JSON.stringify({ at: iso(ctx.rt.clock.now()), action, id, tool_version: VERSION, ...(ctx.rt.host ? { host: ctx.rt.host } : {}) }) + "\n";
  try { await fs.appendFile(await resolveInside(ctx.project.root, `${CHIRON_DIR}/audit.jsonl`), line); } catch { /* the record is the source of truth */ }
}

/** Create a record exclusively (never overwrites), then re-read and validate it to prove it persisted. */
async function persist<T extends { id: string }>(ctx: Ctx, kind: Kind, rec: T): Promise<T> {
  const k = KINDS[kind];
  const rel = `${CHIRON_DIR}/${k.dir}/${rec.id}.yaml`;
  const abs = await resolveInside(ctx.project.root, rel);
  const parsed = (k.schema as z.ZodTypeAny).parse(rec) as T; // fail before touching disk
  await createTextExclusive(abs, stringifyYaml(parsed));
  const back = validateRecord(k.schema as z.ZodTypeAny, await readYamlFile(abs, rel), rel, k.tag) as T;
  if (back.id !== rec.id) throw new ChironError("IO_ERROR", `persisted record did not verify: ${rel}`);
  await audit(ctx, `${kind}.create`, rec.id);
  return back;
}

async function listKind<T>(ctx: Ctx, kind: Kind): Promise<{ records: T[]; problems: Problem[] }> {
  const k = KINDS[kind];
  const dir = await resolveInside(ctx.project.root, `${CHIRON_DIR}/${k.dir}`);
  const records: T[] = [];
  const problems: Problem[] = [];
  let names: string[] = [];
  try { names = (await fs.readdir(dir)).filter((n) => n.endsWith(".yaml")).sort(); } catch { return { records, problems }; }
  for (const n of names) {
    const rel = `${CHIRON_DIR}/${k.dir}/${n}`;
    try {
      const rec = validateRecord(k.schema as z.ZodTypeAny, await readYamlFile(path.join(dir, n), rel), rel, k.tag) as { id: string; project_id: string };
      if (rec.id !== n.slice(0, -5)) throw new ChironError("CORRUPT_RECORD", `${rel}: id ${rec.id} does not match the file name`);
      if (rec.project_id !== ctx.project.meta.id) throw new ChironError("CORRUPT_RECORD", `${rel}: belongs to another project (${rec.project_id})`);
      records.push(rec as T);
    } catch (e) {
      problems.push({ file: rel, code: e instanceof ChironError ? e.code : "IO_ERROR", message: e instanceof Error ? e.message : String(e) });
    }
  }
  return { records, problems };
}

const NONE = { records: [], problems: [] } as { records: never[]; problems: Problem[] };

/** Read only the record kinds an operation needs; reads are linear in the number of records. */
async function loadAll(ctx: Ctx, only?: Kind[]) {
  const want = (k: Kind) => !only || only.includes(k);
  const [a, t, s, r, d] = await Promise.all([
    want("activity") ? listKind<Activity>(ctx, "activity") : NONE, want("attempt") ? listKind<Attempt>(ctx, "attempt") : NONE,
    want("assessment") ? listKind<Assessment>(ctx, "assessment") : NONE, want("review") ? listKind<Review>(ctx, "review") : NONE,
    want("rediscovery") ? listKind<Rediscovery>(ctx, "rediscovery") : NONE,
  ]);
  const byTime = <X extends { created_at?: string; assessed_at?: string }>(x: X[]) => x.sort((p, q) => Date.parse(p.assessed_at ?? p.created_at ?? "") - Date.parse(q.assessed_at ?? q.created_at ?? ""));
  return { activities: byTime(a.records), attempts: byTime(t.records), assessments: byTime(s.records), reviews: byTime(r.records), rediscoveries: byTime(d.records), problems: [...a.problems, ...t.problems, ...s.problems, ...r.problems, ...d.problems] };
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
export interface AttemptInput extends Omit<Attempt, "schema" | "id" | "project_id" | "created_at" | "artifacts" | "status"> { artifacts: ArtifactSpec[] }
export async function recordAttempt(ctx: Ctx, i: AttemptInput) {
  validateAttempt(i);
  notFuture(ctx, i.submitted_at, "submitted_at");
  notFuture(ctx, i.started_at, "started_at");
  const d = await loadAll(ctx, ["activity", "attempt"]);
  need(d.activities.find((a) => a.id === i.activity_id), `activity ${i.activity_id}`);
  if (i.client_ref) {
    const dup = d.attempts.find((a) => a.activity_id === i.activity_id && a.client_ref === i.client_ref);
    if (dup) return { created: false, attempt: dup };
  }
  const artifacts: ArtifactRef[] = [];
  for (const s of i.artifacts) artifacts.push(await captureArtifact(ctx.rt, ctx.project, s));
  const { artifacts: _specs, ...rest } = i;
  const rec: Attempt = { schema: SCHEMAS.attempt, id: newId(PREFIX.attempt, ctx.rt.clock), project_id: ctx.project.meta.id, created_at: now(ctx), status: "submitted", artifacts, ...rest };
  const saved = await persist(ctx, "attempt", rec);
  return { created: true, attempt: saved, not_recoverable: artifacts.filter((a) => !a.snapshot && !a.git_commit).map((a) => a.path) };
}

export async function getAttempt(ctx: Ctx, id: string) {
  const d = await loadAll(ctx, ["attempt", "assessment"]);
  const a = need(d.attempts.find((x) => x.id === id), `attempt ${id}`);
  return { attempt: { ...a, artifacts: await viewAll(ctx, a.artifacts) }, assessments: d.assessments.filter((x) => x.attempt_ids.includes(id)).map((x) => ({ id: x.id, assessed_at: x.assessed_at, outcome: x.outcome })) };
}

// ───────── assessments (append-only) ─────────
export interface AssessmentInput { activity_id: string; attempt_ids: string[]; supersedes?: string | undefined; artifacts?: ArtifactSpec[] | undefined; preserve?: boolean | undefined; body: AssessmentBody }
export async function recordAssessment(ctx: Ctx, i: AssessmentInput) {
  const d = await loadAll(ctx, ["activity", "attempt", "assessment"]);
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
  if (i.body.resolved_misconceptions.length) {
    const known = new Set(effective(d.assessments).flatMap((a) => a.misconceptions.map((m) => m.tag)));
    const unknown = i.body.resolved_misconceptions.filter((t) => !known.has(t));
    if (unknown.length) throw new ChironError("RULE_VIOLATION", `resolved_misconceptions names tags never recorded: ${unknown.join(", ")}`, "Only a misconception recorded in an earlier assessment can be resolved; reuse its exact tag.");
  }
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
    created: true, assessment: saved, assistance_applied: assistance,
    not_recoverable: artifacts.filter((a) => !a.snapshot && !a.git_commit).map((a) => a.path),
    ...(changed.length ? { note: "files differ from what the attempt recorded; this assessment is tied to the hashes listed in artifacts" } : {}),
  };
}

// ───────── reviews / rediscoveries ─────────
export interface ReviewInput extends Omit<Review, "schema" | "id" | "project_id" | "created_at" | "artifacts"> { artifacts: ArtifactSpec[] }
export async function recordReview(ctx: Ctx, i: ReviewInput) {
  validateReview(i);
  notFuture(ctx, i.performed_at, "performed_at");
  const [d, comps] = await Promise.all([loadAll(ctx, ["activity"]), readCompetencies(ctx)]);
  if (i.activity_id) {
    const a = need(d.activities.find((x) => x.id === i.activity_id), `activity ${i.activity_id}`);
    if (!compsOf(a).includes(i.competency)) throw new ChironError("INVALID_INPUT", `activity ${a.id} does not cover competency ${i.competency}`);
  }
  if (!comps[i.competency] && !d.activities.some((a) => compsOf(a).includes(i.competency))) {
    throw new ChironError("NOT_FOUND", `unknown competency ${i.competency}`, "Review a competency that has been defined or practised; check chiron_review_queue for exact names.");
  }
  const artifacts: ArtifactRef[] = [];
  for (const s of i.artifacts) artifacts.push(await captureArtifact(ctx.rt, ctx.project, s));
  const { artifacts: _s, ...rest } = i;
  const review = await persist(ctx, "review", { schema: SCHEMAS.review, id: newId(PREFIX.review, ctx.rt.clock), project_id: ctx.project.meta.id, created_at: now(ctx), artifacts, ...rest } as Review);
  const after = await loadAll(ctx, ["activity", "assessment", "review"]);
  const next = reviewQueue(after, ctx.rt.clock.now(), true).find((q) => q.competency === review.competency);
  return { created: true, review, next_review: next ? { due_at: next.due_at, review_step: next.review_step } : null };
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
export async function getProgress(ctx: Ctx, competency?: string) {
  const [d, competencies] = await Promise.all([loadAll(ctx, ["activity", "attempt", "assessment", "review"]), readCompetencies(ctx)]);
  return { project_id: ctx.project.meta.id, competencies: progressOf({ ...d, competencies }, competency), problems: d.problems };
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
  let next: { source: string; text: string };
  if (open.length) next = { source: "open_activity", text: `${open[open.length - 1]!.title} (${open[open.length - 1]!.id})` };
  else if (lastAssessment?.next_steps[0]) next = { source: "last_assessment", text: lastAssessment.next_steps[0].description };
  else if (prog.length) { const p = prog.find((x) => !x.mastery_claim_supported) ?? prog[0]!; next = { source: "progress", text: `${p.competency}: ${p.suggested_next} (${p.rationale})` }; }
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
    for (const t of attemptsOf.get(a.id) ?? []) L.push(`- attempt ${t.id} at ${t.submitted_at}: assistance **${t.assistance.level}** (${t.assistance.evidence}${t.assistance.hints !== undefined ? `, ${t.assistance.hints} hint(s)` : ""})${t.self_assessment?.confidence ? `; self-rated confidence ${t.self_assessment.confidence}` : ""}; files: ${t.artifacts.map((r) => `${r.path}@${r.sha256.slice(0, 12)}`).join(", ") || "none"}`);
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
