import { compsOf, effective, reviewTime, ts } from "./evidence.js";
import type { MemoryState, MemoryStatus, Trial } from "./memory.js";
import type { Activity, Assessment, Item, Review } from "./schema.js";

// ───────── scoped misconceptions (bug 9) ─────────
/** A misconception is keyed by competency and tag: `comp:tag`. */
export const misconceptionKey = (competency: string, tag: string): string => `${competency}:${tag}`;

export interface MisconceptionState {
  /** Open misconceptions per competency (tags only), in tag order. */
  open: Map<string, string[]>;
  /** Tags recorded two or more times per competency. */
  recurring: Map<string, string[]>;
  /** Every key ever recorded, for validating resolved_misconceptions. */
  known: Set<string>;
}

/** Keys an assessment's `resolved_misconceptions` names: `comp:tag` as given, a bare `tag` for each of the activity's competencies. */
export const resolvedKeys = (refs: string[], comps: string[]): string[] => refs.flatMap((r) => (r.includes(":") ? [r] : comps.map((c) => misconceptionKey(c, r))));

/**
 * Replay misconceptions in time order. A tag opens on the competency it names (or every competency of the activity,
 * or the review's competency) and closes only when a later assessment resolves that same key; absence is not correction.
 */
export function misconceptionState(assessments: Assessment[], activities: Activity[], reviews: Review[] = []): MisconceptionState {
  const acts = new Map(activities.map((a) => [a.id, a]));
  type Ev = { t: number; open: string[]; resolve: string[] };
  const evs: Ev[] = [];
  for (const a of effective(assessments)) {
    const comps = compsOf(acts.get(a.activity_id));
    evs.push({ t: ts(a.assessed_at), open: a.misconceptions.flatMap((m) => (m.competency ? [m.competency] : comps).map((c) => misconceptionKey(c, m.tag))), resolve: resolvedKeys(a.resolved_misconceptions, comps) });
  }
  for (const r of reviews) if (r.misconception_tag) evs.push({ t: reviewTime(r), open: [misconceptionKey(r.competency, r.misconception_tag)], resolve: [] });
  evs.sort((a, b) => a.t - b.t);
  const open = new Set<string>();
  const counts = new Map<string, number>();
  for (const e of evs) {
    for (const k of e.resolve) open.delete(k);
    for (const k of e.open) { open.add(k); counts.set(k, (counts.get(k) ?? 0) + 1); }
  }
  const byComp = (keys: Iterable<string>) => {
    const m = new Map<string, string[]>();
    for (const k of keys) { const i = k.indexOf(":"); const c = k.slice(0, i); m.set(c, [...(m.get(c) ?? []), k.slice(i + 1)].sort()); }
    return m;
  };
  return { open: byComp(open), recurring: byComp([...counts].filter(([, n]) => n >= 2).map(([k]) => k)), known: new Set(counts.keys()) };
}

// ───────── mastery (§10) ─────────
export type Status = MemoryStatus | "independent" | "mastered";
export const MASTERY_CONDITIONS = ["independent", "durable", "unseen_variant", "corroborated", "no_open_misconceptions", "not_lapsed"] as const;
export type MasteryCondition = (typeof MASTERY_CONDITIONS)[number];

export interface MasteryInput {
  competency: string;
  state: MemoryState | undefined;
  /** An unaided, fully solved transfer task assessed at the transfer level. */
  independent: boolean;
  /** Distinct activities or items fully met unaided at independent_solution or above. */
  corroborating: number;
  open_misconceptions: string[];
  /** Counted trials, time-ordered (memoryStates has marked them). */
  trials: Trial[];
  items: Map<string, Item>;
  activities: Map<string, Activity>;
}
export interface Mastery { status: Status; mastery_missing: MasteryCondition[]; mastery_claim_supported: boolean }

/**
 * Condition 3: two unaided rung-0 first-try successes in distinct sessions and study days, at least one on a variant
 * never attempted before: a vetted item of a different family or at near/far transfer distance, or an assessed
 * transfer activity. Unvetted items never count as the unseen variant.
 */
export function unseenVariant(comp: string, trials: Trial[], items: Map<string, Item>, activities: Map<string, Activity>): boolean {
  const ok = trials.filter((t) => t.competency === comp && t.counted && t.correct && t.unaided);
  const seenItems = new Set<string>();
  const seenFamilies = new Set<string>();
  const fresh = new Set<Trial>();
  for (const t of trials.filter((x) => x.competency === comp)) {
    const it = t.item_id ? items.get(t.item_id) : undefined;
    if (ok.includes(t)) {
      const novelItem = it && it.vetted && !seenItems.has(it.id) && (it.transfer_distance !== "same" || (it.family !== undefined && seenFamilies.size > 0 && !seenFamilies.has(it.family)));
      const transferAct = !it && t.source === "assessment" && activities.get(t.activity_id ?? "")?.role === "transfer";
      if (novelItem || transferAct) fresh.add(t);
    }
    if (it) { seenItems.add(it.id); if (it.family) seenFamilies.add(it.family); }
  }
  for (const f of fresh) if (ok.some((o) => o !== f && o.day !== f.day && o.session !== f.session)) return true;
  return false;
}

export function mastery(m: MasteryInput): Mastery {
  const s = m.state;
  const missing: MasteryCondition[] = [];
  if (!m.independent) missing.push("independent");
  if (!s?.durable) missing.push("durable");
  if (!unseenVariant(m.competency, m.trials, m.items, m.activities)) missing.push("unseen_variant");
  if (m.corroborating < 2) missing.push("corroborated");
  if (m.open_misconceptions.length) missing.push("no_open_misconceptions");
  if (s?.lapsed) missing.push("not_lapsed");
  const base: MemoryStatus = s?.status ?? "not_started";
  const status: Status = !missing.length ? "mastered" : s?.durable && m.independent ? "independent" : base;
  return { status, mastery_missing: missing, mastery_claim_supported: missing.length === 0 };
}

/** Too few items for interleaving and transfer (§10.4): fewer than 3, fewer than 2 surfaces, or no compare_cases. */
export function variantGap(comp: string, items: Item[]): string[] {
  const live = items.filter((i) => i.competency === comp && !i.retired);
  const gaps: string[] = [];
  if (live.length < 3) gaps.push(`only ${live.length} item(s); author at least 3 variants`);
  if (new Set(live.flatMap((i) => i.surface)).size < 2) gaps.push("fewer than 2 surface contexts; vary the setting, not just the numbers");
  if (!live.some((i) => i.kind === "compare_cases")) gaps.push("no compare_cases item contrasting it with a look-alike");
  return gaps;
}
