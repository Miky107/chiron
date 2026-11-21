import { causeCounts, repairs } from "../domain/causes.js";
import { difficultyOf, difficultyTargets, paramsOf } from "../domain/difficulty.js";
import { confusableGroups, interleave, partnerGaps } from "../domain/interleave.js";
import { variantGap } from "../domain/mastery.js";
import { activeGoals } from "../domain/memory.js";
import { ITEM_MINUTES } from "../domain/schema.js";
import { derivedViews } from "./memo.js";
import type { Ctx } from "./records.js";
import { loadStudy } from "./study.js";

export interface SetInput { competencies?: string[] | undefined; goal_id?: string | undefined; size: number; mode: "interleaved" | "blocked" | "auto" }

/** Closeness to the difficulty target, preferring work at or just above it over work below it. */
const fit = (diff: number, target: number) => (diff >= target ? diff - target : target - diff + 0.5);

/** Items for a set, shared by the practice set and the exam. `exam` keeps only vetted items and ignores the memory schedule's mode. */
async function select(ctx: Ctx, i: SetInput, exam: boolean) {
  const { d } = await loadStudy(ctx);
  const now = ctx.rt.clock.now();
  const views = derivedViews(d, now);
  const { states, trials } = views;
  const goals = activeGoals(d.goals).filter((g) => !i.goal_id || g.id === i.goal_id);
  const scope = new Set(i.competencies?.length ? i.competencies : goals.length ? goals.flatMap((g) => g.competencies) : Object.keys(d.competencies));
  const urgency = (c: string) => { const s = states.get(c); return s?.due_at ? Date.parse(s.due_at) : Infinity; };
  const dominant = new Map([...causeCounts(d)].filter(([, k]) => k.dominant).map(([c, k]) => [c, k.dominant!]));
  const targets = difficultyTargets(d, trials);
  const start = paramsOf(d.settings).start;
  const target = (c: string) => targets.get(c)?.target ?? start;
  const diff = (x: (typeof d.items & {})[number]) => difficultyOf(x);
  const hits = (x: (typeof d.items & {})[number]) => repairs(x, dominant.get(x.competency));
  const pool = d.items!.filter((x) => scope.has(x.competency) && !x.retired && x.kind !== "prequestion" && (!exam || x.vetted))
    .sort((a, b) => (exam ? 0 : urgency(a.competency) - urgency(b.competency)) || Number(b.vetted) - Number(a.vetted) || (exam ? 0 : Number(hits(b)) - Number(hits(a))) || (exam ? 0 : fit(diff(a), target(a.competency)) - fit(diff(b), target(b.competency))) || a.id.localeCompare(b.id));
  // At most ceil(size / competencies) per competency, so one unit cannot crowd out the rest.
  const per = Math.max(1, Math.ceil(i.size / Math.max(1, new Set(pool.map((x) => x.competency)).size)));
  const counts = new Map<string, number>();
  const chosen = pool.filter((x) => { const n = counts.get(x.competency) ?? 0; if (n >= per) return false; counts.set(x.competency, n + 1); return true; }).slice(0, i.size);
  const entries = chosen.map((x) => ({
    competency: x.competency, item_id: x.id, kind: x.kind, prompt: x.prompt, est_min: x.est_minutes ?? ITEM_MINUTES[x.kind],
    difficulty: diff(x), target_difficulty: target(x.competency), ...(x.time_limit_s !== undefined ? { time_limit_s: x.time_limit_s } : {}),
    ...(hits(x) ? { target_cause: dominant.get(x.competency)! } : {}),
  }));
  const gaps = [...scope].flatMap((c) => [...variantGap(c, d.items!), ...partnerGaps(c, d.competencies, d.items!)].map((g) => `${c}: ${g}`));
  const focus = [...scope].filter((c) => dominant.has(c)).sort().map((c) => ({ competency: c, cause: dominant.get(c)! }));
  return { d, now, states, chosen, entries, gaps, focus };
}

/** A short practice set: due units first, then the rest of the scope, interleaved across confusable competencies (§7.5). */
export async function practiceSet(ctx: Ctx, i: SetInput) {
  const { d, now, states, chosen, entries, gaps, focus } = await select(ctx, i, false);
  const il = i.mode === "blocked" ? { entries: entries.map((e) => ({ ...e, method_id_step: false })), mode: "blocked" as const, reason: "blocked on request" } : interleave(entries, confusableGroups(d.competencies, d.reviews), states, now);
  return {
    set_id: `set_${now.getTime().toString(36)}`, mode: il.mode, reason: il.reason, items: il.entries, gaps,
    ...(focus.length ? { focus, focus_note: "items marked target_cause repair the dominant cause of recent misses in that competency" } : {}),
    ...(chosen.length < i.size ? { note: `only ${chosen.length} item(s) available; author more with chiron_item_upsert` } : {}),
  };
}

/** Rules every exam carries: the exam is evidence only if these held. */
export const EXAM_RULES = [
  "no hints, no cues, no reveal until every item is answered",
  "check each response with chiron_item_check passing session_id and elapsed_s; hint rung stays 0",
  "stop at the total time; unanswered items are recorded as forgot",
  "feedback comes after the last item, not between items",
];

/** A mixed-competency exam: vetted items only, one per competency in turn, never interleaved by memory state. Writes nothing. */
export async function examBuild(ctx: Ctx, i: SetInput) {
  const { now, chosen, entries, gaps } = await select(ctx, i, true);
  // Round-robin over competencies so no two neighbours share one when avoidable.
  const queues = new Map<string, typeof entries>();
  for (const e of [...entries].sort((a, b) => a.competency.localeCompare(b.competency))) queues.set(e.competency, [...(queues.get(e.competency) ?? []), e]);
  const items: typeof entries = [];
  while (items.length < entries.length) for (const q of queues.values()) { const e = q.shift(); if (e) items.push(e); }
  const total = items.reduce((s, e) => s + (e.time_limit_s !== undefined ? e.time_limit_s / 60 : e.est_min), 0);
  return {
    exam_id: `exam_${now.getTime().toString(36)}`, items, competencies: [...queues.keys()].sort(), total_min: Math.round(total * 10) / 10, rules: EXAM_RULES, gaps,
    ...(chosen.length < i.size ? { note: `only ${chosen.length} vetted item(s) available; vet or author more with chiron_item_upsert` } : {}),
  };
}
