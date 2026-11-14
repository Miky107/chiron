import * as path from "node:path";
import { z } from "zod";
import { iso } from "../core/clock.js";
import { CHIRON_DIR } from "../core/version.js";
import { ACTIVITY_KINDS, confidenceInput, recordId, slug } from "../domain/schema.js";
import * as store from "../storage/store.js";
import { loadState } from "../storage/load.js";
import { withLock } from "../storage/fsafe.js";
import { closeActivity } from "../storage/study.js";
import { orNoStudy } from "./no-study.js";
import { append, ctx, tool, withSel, type Tool } from "./common.js";

/**
 * "I studied X for an hour" is evidence too, just weak: it is kept as a user-reported attempt on its own activity, with
 * unknown assistance, so it never supports a level by itself. At most two follow-up questions turn it into something
 * checkable; the learner may decline them.
 */
export const SELF_REPORT_FOLLOW_UPS = 2;

interface FollowUpState { topic: string; confidence: boolean; competencies: boolean }
interface FollowUp { ask: string; record: string }

/** Candidate follow-ups, most useful first; each applies only when the report lacks what it asks for. */
const FOLLOW_UPS: { when: (s: FollowUpState) => boolean; make: (s: FollowUpState) => FollowUp }[] = [
  {
    when: () => true,
    make: (s) => ({ ask: `Without notes, what is one thing from ${s.topic} you could explain or use right now?`, record: "chiron_attempt_record on activity_id, type retrieval, with the learner's answer; never answer it for them" }),
  },
  {
    when: (s) => !s.confidence,
    make: () => ({ ask: "How sure are you that you could do it again without help (0-100)?", record: "self_confidence on that attempt" }),
  },
  {
    when: (s) => !s.competencies,
    make: () => ({ ask: "Which skill in this study was it for?", record: "chiron_competency_upsert if it is new; later work names it" }),
  },
];

/** The follow-up questions for a self-report (pure): at most SELF_REPORT_FOLLOW_UPS, in priority order. */
export function followUps(s: FollowUpState): FollowUp[] {
  return FOLLOW_UPS.filter((f) => f.when(s)).slice(0, SELF_REPORT_FOLLOW_UPS).map((f) => f.make(s));
}

/** A report sent again within this many minutes (a retried call, a second turn) returns the first record instead of a copy. */
export const SELF_REPORT_REPEAT_MINUTES = 30;
const TITLE = "Self-report: ";

const sameText = (a: string, b: string) => a.trim().replace(/\s+/g, " ") === b.trim().replace(/\s+/g, " ");
interface Recorded { id: string; activity_id: string; summary: string; submitted_at: string }

/** The newest live self-report attempt with the same text, submitted within the repeat window before `now` (pure). */
export function repeatOf(report: string, now: Date, attempts: readonly Recorded[], activities: readonly { id: string; title: string }[]): Recorded | undefined {
  const reports = new Set(activities.filter((a) => a.title.startsWith(TITLE)).map((a) => a.id));
  const since = now.getTime() - SELF_REPORT_REPEAT_MINUTES * 60_000;
  return attempts.filter((t) => reports.has(t.activity_id) && sameText(t.summary, report) && Date.parse(t.submitted_at) >= since && Date.parse(t.submitted_at) <= now.getTime())
    .sort((x, y) => Date.parse(y.submitted_at) - Date.parse(x.submitted_at))[0];
}

const LOW = "self-reported after the fact: nothing was observed, so assistance is unknown and it supports no level until a follow-up or later work checks it";

/** Turning a learner's own account of a session into low-confidence evidence. */
export const SELF_REPORT_TOOLS: Tool[] = [
  tool({
    name: "chiron_self_report", title: "Record what the learner says they studied", annotations: append,
    description: `Use when the learner tells you what they studied or did on their own (e.g. 'I read chapter 3 and did the exercises'), with or without a plan or open activity. Records their account as low-confidence evidence (its own activity and a user-reported attempt with unknown assistance) and returns at most two follow_ups: ask them one at a time, accept a 'no', and record answers as the follow_up says. Pass the learner's words, not your summary of what they probably learned. The same words again within ${SELF_REPORT_REPEAT_MINUTES} minutes return the first record (duplicate: true), never a copy. With no study set up it answers status no_study and saves nothing.`,
    shape: withSel({
      report: z.string().min(1).max(4000).describe("What the learner said they did or learned, in their words."),
      topic: z.string().min(1).max(200).describe("What it was about, in a few words."),
      competencies: z.array(slug).max(20).default([]).describe("Competencies it was for, when clear; otherwise left out."),
      minutes: z.number().int().min(1).max(1440).optional().describe("How long they say it took."),
      kind: z.enum(ACTIVITY_KINDS).default("other"),
      self_confidence: confidenceInput.optional().describe("Only if the learner gave it."),
      session_id: recordId.optional(),
    }),
    run: orNoStudy(async (rt, a, o) => {
      const c = await ctx(rt, a, o);
      const at = rt.clock.now();
      const asks = followUps({ topic: a.topic, confidence: a.self_confidence !== undefined, competencies: a.competencies.length > 0 });
      // Under one lock per study, so two identical calls at once (parallel tool calls) still record once.
      return withLock(path.join(c.project.root, CHIRON_DIR, "self-report.lock"), async () => {
        const seen = await loadState(c, ["activity", "attempt"]);
        const first = repeatOf(a.report, at, seen.attempts, seen.activitys);
        if (first) return { recorded: true, duplicate: true, activity_id: first.activity_id, attempt_id: first.id, confidence: "low", why: LOW, follow_ups: asks };
        const act = await store.createActivity(c, {
          title: `${TITLE}${a.topic}`, kind: a.kind, role: "practice", scaffold: "full_problem",
          goal: a.topic, success_condition: "None set: reported by the learner after the fact; check it with a retrieval question before relying on it.",
          competencies: a.competencies, uncategorized: a.competencies.length === 0, sources: [], relations: {},
        } as never);
        const att = await store.recordAttempt(c, {
          activity_id: act.activity.id, type: "explanation", summary: a.report, fidelity: "summary",
          assistance: { level: "unknown", evidence: "unknown", notes: "self-report after the fact; nothing observed", derived_from_hints: false },
          ...(a.self_confidence !== undefined ? { self_assessment: { confidence_pct: a.self_confidence } } : {}),
          ...(a.session_id ? { session_id: a.session_id } : {}),
          ...(a.minutes ? { started_at: iso(new Date(at.getTime() - a.minutes * 60_000)) } : {}),
          artifacts: [], submitted_at: iso(at),
        } as never);
        // Closed at once: the session is over, so the planner must not offer it as open work (follow-up attempts still attach to it).
        await closeActivity(c, { activity_id: act.activity.id, status: "completed", reason: "self-report recorded after the fact" });
        const warnings = [...(act.warnings ?? []), ...att.warnings.filter((w: string) => !w.startsWith("no confidence recorded"))];
        return {
          recorded: true, activity_id: act.activity.id, attempt_id: att.attempt_id, confidence: "low", why: LOW,
          follow_ups: asks,
          ...(warnings.length ? { warnings } : {}),
        };
      });
    }, { saved: false, report_not_saved: "No study exists, so the report was not saved; offer to create one, then record it." }),
  }),
];
