import { DAY } from "./evidence.js";
import type { MemoryState } from "./memory.js";
import type { Competency, Item, Review } from "./schema.js";

/**
 * Interleaving (§7.5): mixing look-alike problems trains choosing the method, not just running it. It helps only
 * once each method is known, so units acquired less than a day ago stay blocked, and a lone competency has nothing
 * to discriminate against.
 */
export interface Interleavable { competency: string }
export interface Interleaved<T> { entries: (T & { method_id_step: boolean })[]; mode: "interleaved" | "blocked"; reason: string }

/** Confusable groups: the symmetric closure of `confusable_with` plus pairs the learner mixed up (method_chosen ≠ competency). */
export function confusableGroups(comps: Record<string, Pick<Competency, "confusable_with">>, reviews: Pick<Review, "competency" | "method_chosen">[] = []): Map<string, Set<string>> {
  const parent = new Map<string, string>();
  const find = (x: string): string => { let r = x; while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!; parent.set(x, r); return r; };
  const union = (a: string, b: string) => { if (!parent.has(a)) parent.set(a, a); if (!parent.has(b)) parent.set(b, b); const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
  for (const [c, v] of Object.entries(comps)) for (const o of v.confusable_with ?? []) union(c, o);
  for (const r of reviews) if (r.method_chosen && r.method_chosen !== r.competency) union(r.competency, r.method_chosen);
  const groups = new Map<string, Set<string>>();
  for (const c of parent.keys()) { const root = find(c); const g = groups.get(root) ?? new Set<string>(); g.add(c); groups.set(root, g); }
  const out = new Map<string, Set<string>>();
  for (const g of groups.values()) for (const c of g) out.set(c, g);
  return out;
}

/**
 * Look-alikes of `comp` with no live practice item (prequestions aside): interleaving needs an item on each side, so
 * ask for a variant of each. Only declared `confusable_with` pairs count here, in either direction.
 */
export function partnerGaps(comp: string, comps: Record<string, Pick<Competency, "confusable_with">>, items: Pick<Item, "competency" | "kind" | "retired">[]): string[] {
  const partners = new Set([...(comps[comp]?.confusable_with ?? []), ...Object.entries(comps).filter(([, v]) => v.confusable_with?.includes(comp)).map(([k]) => k)]);
  partners.delete(comp);
  const has = new Set(items.filter((i) => !i.retired && i.kind !== "prequestion").map((i) => i.competency));
  return [...partners].filter((p) => !has.has(p)).sort().map((p) => `its look-alike ${p} has no practice items, so it cannot be interleaved with ${comp}: write a variant of ${p} with chiron_item_upsert`);
}

/**
 * Order entries so that consecutive ones come from different competencies, confusable partners adjacent, with a
 * method-identification step on each entry that has a confusable partner in the set. Stable within a competency.
 */
export function interleave<T extends Interleavable>(entries: T[], groups: Map<string, Set<string>>, states: Map<string, MemoryState>, now: Date): Interleaved<T> {
  const fresh = (c: string) => { const a = states.get(c)?.acquired_at; return !a || now.getTime() - Date.parse(a) < DAY; };
  const comps = [...new Set(entries.map((e) => e.competency))];
  const mixable = comps.filter((c) => !fresh(c));
  const partnered = new Set(mixable.filter((c) => mixable.some((o) => o !== c && groups.get(c)?.has(o))));
  if (mixable.length < 2) {
    const reason = comps.length < 2 ? "no confusable partner due" : "units acquired less than a day ago stay blocked until each method is known";
    return { entries: entries.map((e) => ({ ...e, method_id_step: false })), mode: "blocked", reason };
  }
  // Round-robin across competencies, confusable groups first so look-alikes sit next to each other.
  const queues = new Map<string, T[]>();
  for (const e of entries) queues.set(e.competency, [...(queues.get(e.competency) ?? []), e]);
  const order = [...comps].sort((a, b) => Number(partnered.has(b)) - Number(partnered.has(a)) || [...(groups.get(a) ?? [a])].sort()[0]!.localeCompare([...(groups.get(b) ?? [b])].sort()[0]!) || a.localeCompare(b));
  const out: (T & { method_id_step: boolean })[] = [];
  let last = "";
  while (out.length < entries.length) {
    const pick = order.find((c) => c !== last && queues.get(c)?.length) ?? order.find((c) => queues.get(c)?.length)!;
    const e = queues.get(pick)!.shift()!;
    out.push({ ...e, method_id_step: partnered.has(pick) });
    last = pick;
  }
  const reason = partnered.size
    ? `interleaved ${comps.length} competencies; ${partnered.size} have look-alikes, so name the method before solving`
    : `interleaved ${comps.length} competencies so each retrieval starts cold`;
  return { entries: out, mode: "interleaved", reason };
}
