import { ChironError } from "../core/errors.js";
import { pendingFollowups, requireMisconception } from "../domain/calibration.js";
import { compsOf, effective } from "../domain/evidence.js";
import { deriveAssistance, hintsFor } from "../domain/hints.js";
import { misconceptionState, resolvedKeys } from "../domain/mastery.js";
import { memoryStates, studyDay, trialsOf, type StudyData } from "../domain/memory.js";
import type { Activity, Assessment, AssessmentBody, Assistance, Attempt, Hint, Review } from "../domain/schema.js";

/** Attempt-side derivation (§8.3): rung and label from the hints the server saw; same-day retries are not first tries. */
export function deriveAttempt(
  i: { activity_id: string; session_id?: string | undefined; item_id?: string | undefined; submitted_at: string; assistance: { level: Assistance }; hint_max_rung?: number | undefined; bottom_out?: boolean | undefined },
  prior: Attempt[], hints: Hint[], settings?: StudyData["settings"],
) {
  const mine = prior.filter((a) => a.activity_id === i.activity_id && Date.parse(a.submitted_at) <= Date.parse(i.submitted_at));
  const prev = mine.at(-1);
  const seen = hintsFor(hints, { session_id: i.session_id, activity_id: i.activity_id, item_id: i.item_id, since: prev?.submitted_at, until: i.submitted_at });
  const der = deriveAssistance(i.assistance.level, i.hint_max_rung ?? 0, seen, i.bottom_out);
  const day = studyDay(Date.parse(i.submitted_at), settings);
  const first_try = !mine.some((a) => studyDay(Date.parse(a.submitted_at), settings) === day);
  const warnings = [...der.warnings];
  if (!first_try) warnings.push("a retry on the same study day: it does not count as a first try for memory or calibration");
  return { level: der.level, rung: der.rung, derived_from_hints: der.derived_from_hints, first_try, hints_seen: seen.length, warnings };
}

/** Whitespace, case and statement terminators do not make a copy original. */
const flat = (s: string) => s.toLowerCase().replace(/[;\s]+/g, " ").trim();
/** Below this, a match is as likely a short correct answer as a copy. */
const MIN_REFERENCE = 40;

/**
 * The bodies of a reference's top-level definitions: a line at column 0 opens a block, its indented lines are the
 * body. The signature is dropped, since starter files share it; blank and comment-only lines are dropped too.
 */
function bodies(reference: string): string[] {
  const out: string[][] = [];
  for (const line of reference.split(/\r?\n/)) {
    if (!line.trim() || /^\s*(#|\/\/|--)/.test(line)) continue;
    if (/^\S/.test(line)) out.push([]);
    else out.at(-1)?.push(line);
  }
  return out.map((b) => b.join("\n")).filter((b) => flat(b).length >= MIN_REFERENCE);
}

/**
 * Provenance (§8.3): work that contains an agent-written reference solution verbatim (whole, or one definition's
 * body) was most likely shown, not written. Returns the capped level, or undefined when nothing matches or the
 * level already admits generated work.
 */
export function referenceCopy(references: string[], texts: string[], level: Assistance): Assistance | undefined {
  if (!references.length || level === "generated" || level === "pair_programming") return undefined;
  const work = texts.map(flat);
  const parts = references.flatMap((r) => [r, ...bodies(r)]).map(flat).filter((r) => r.length >= MIN_REFERENCE);
  return parts.some((p) => work.some((t) => t.includes(p))) ? "generated" : undefined;
}

/** Review-side derivation: confident failures need a misconception, hints raise the rung, Easy only on clean recall. */
export function deriveReview(
  i: Pick<Review, "competency" | "outcome" | "assistance" | "performed_at"> & { session_id?: string | undefined; item_id?: string | undefined; activity_id?: string | undefined; hint_rung?: number | undefined; confidence_pct?: number | undefined; misconception_tag?: string | undefined; no_misconception_reason?: string | undefined; accept_easy?: boolean | undefined; over_time?: boolean | undefined },
  prior: Review[], hints: Hint[],
) {
  requireMisconception(i.confidence_pct, i.outcome !== "recalled", !!i.misconception_tag, i.no_misconception_reason);
  const prev = prior.filter((r) => r.competency === i.competency && Date.parse(r.performed_at) <= Date.parse(i.performed_at)).at(-1);
  const seen = hints.length ? hintsFor(hints, { session_id: i.session_id, activity_id: i.activity_id, item_id: i.item_id, since: prev?.performed_at, until: i.performed_at }) : [];
  const der = deriveAssistance(i.assistance, i.hint_rung ?? 0, seen);
  const warnings = [...der.warnings];
  let outcome = i.outcome;
  if (der.level === "generated" && outcome !== "forgot") { warnings.push(`the answer was given (rung 4), so "${outcome}" is recorded as "forgot"`); outcome = "forgot"; }
  const easy = !!i.accept_easy && outcome === "recalled" && der.rung === 0 && der.level === "none" && !i.over_time;
  if (i.accept_easy && !easy) warnings.push("Easy is only accepted for unaided, in-time recall; graded as Good");
  if (i.over_time && outcome === "recalled" && der.rung === 0 && der.level === "none") warnings.push("over the time limit: a correct answer is graded at most Hard");
  return { outcome, assistance: der.level, hint_rung: der.rung, easy_accepted: easy, derived_from_hints: der.derived_from_hints, warnings };
}

/** What the scheduler now believes about the reviewed unit. */
export function reviewResult(d: StudyData, review: Review, now: Date) {
  const trials = trialsOf(d);
  const states = memoryStates(d, { now }, trials);
  const t = trials.find((x) => x.id === review.id);
  const unit = t?.unit ?? review.competency;
  const s = states.get(unit);
  const follow = pendingFollowups(trials, states).find((f) => f.error_id === review.id);
  return {
    grade: t?.grade ?? null, counted_as_first_try: t?.counted ?? false,
    state: { S: s?.s ?? null, D: s?.d ?? null, R_now: s?.r_now ?? null, status: s?.status ?? "not_started" },
    due_at: s?.due_at ?? null, requeue: review.outcome !== "recalled",
    ...(follow ? { hypercorrect_due_at: follow.due_at } : {}),
  };
}

/** Bug 9: a resolved tag must name a misconception recorded on one of this activity's competencies (or as `comp:tag`). */
export function checkResolved(refs: string[], activity: Activity, assessments: Assessment[], activities: Activity[], reviews: Review[]): void {
  if (!refs.length) return;
  const { known } = misconceptionState(effective(assessments), activities, reviews);
  const comps = compsOf(activity);
  const unknown = refs.filter((r) => !resolvedKeys([r], comps).some((k) => known.has(k)));
  if (unknown.length) throw new ChironError("RULE_VIOLATION", `resolved_misconceptions names tags never recorded: ${unknown.join(", ")}`, "Only a misconception recorded in an earlier assessment or review of this activity's competencies can be resolved; reuse its exact tag, or write competency:tag.");
}

/** Bug 2: a multi-competency failure must say which competencies failed, or none of them lapses. */
export function attributionWarnings(body: AssessmentBody, activity: Activity): string[] {
  const comps = compsOf(activity);
  const bad = (body.failed_competencies ?? []).filter((c) => !comps.includes(c));
  if (bad.length) throw new ChironError("INVALID_INPUT", `failed_competencies names competencies outside the activity: ${bad.join(", ")}`);
  const failed = body.outcome === "does_not_meet" || body.outcome === "partially_meets";
  if (!failed || comps.length < 2 || body.failed_competencies?.length || body.misconceptions.some((m) => m.competency)) return [];
  throw new ChironError("RULE_VIOLATION", `this activity covers ${comps.join(", ")}: a failed or partial outcome must name failed_competencies (or give each misconception its competency)`, "Otherwise the failure lapses none of them and the negative evidence is lost.");
}

/**
 * A right answer the learner called a guess, with no reasoning assessed, may be luck: it evidences at most
 * guided_application. Confidence below 50 counts as a guess.
 */
export function guessCap(body: AssessmentBody, attempts: Attempt[]): void {
  const lvl = body.level_demonstrated;
  if (!lvl || !["independent_solution", "transfer", "research_inquiry"].includes(lvl)) return;
  if (["meets", "partial"].includes(body.dimensions.reasoning.status)) return;
  const guessed = attempts.filter((a) => (a.self_assessment?.confidence_pct ?? 100) < 50);
  if (guessed.length) {
    throw new ChironError("RULE_VIOLATION", `level ${lvl} needs assessed reasoning when the learner was guessing (confidence ${guessed.map((a) => a.self_assessment!.confidence_pct).join(", ")} on ${guessed.map((a) => a.id).join(", ")})`, "Assess the reasoning (ask the learner to explain the steps), or record at most guided_application.");
  }
}
