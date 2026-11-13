import { describe, expect, it } from "vitest";
import { DEFAULT_MODEL, retrievability } from "../src/domain/fsrs.js";
import { ENCOMPASS, memoryStates, trialsOf, type StudyData } from "../src/domain/memory.js";
import { outcomes } from "../src/domain/outcomes.js";
import { plan, type Entry, type Plan } from "../src/domain/planner.js";
import { progress } from "../src/domain/progress.js";
import type { Competency } from "../src/domain/schema.js";
import { act, asm, at, attempt, goal, rev, study } from "./helpers/fixtures.js";

// §20.2 "Simulation": a learner with a known forgetting curve, 60 units, 90 days and 20 minutes a day, who does
// exactly what `plan today` says. Each unit's true stability is the model's estimate times a hidden per-unit factor
// in [0.8, 1.25], so the scheduler is right on average but wrong for every single unit, as with a real learner.

const UNITS = 60;
const DAYS = 90;
const BUDGET = 20;
const EXAM = 45;
const TARGET = 0.9;
const REVIEWS = new Set<Entry["rule"]>(["due_review", "requeue", "hypercorrect"]);

/** Deterministic PRNG (mulberry32) so the run is reproducible. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

interface DayLog { day: number; plan: Plan; spent: number; triage: boolean; retrieved: Set<string> }
interface Run { logs: DayLog[]; atReview: { day: number; unit: string; p: number; recalled: boolean; capped: boolean }[]; d: StudyData; examDay: number }

/**
 * `chains`: units come in prerequisite chains of 3 (u00 → u01 → u02, …). `assumed`: the implicit-credit weight the
 * scheduler uses (§9.7); `real`: the one the hidden learner actually gets, so a scheduler that over-credits shows up
 * as lost retention.
 */
interface SimOpts { chains: boolean; assumed: number; real: number }
function simulate(seed: number, o: SimOpts = { chains: false, assumed: ENCOMPASS, real: ENCOMPASS }): Run {
  const rand = rng(seed);
  const names = Array.from({ length: UNITS }, (_, i) => `u${String(i).padStart(2, "0")}`);
  const comps: Record<string, Competency> = Object.fromEntries(names.map((id) => [id, { id, name: id, prerequisites: o.chains && Number(id.slice(1)) % 3 ? [`u${String(Number(id.slice(1)) - 1).padStart(2, "0")}`] : [], importance: "core" } as unknown as Competency]));
  const factor = new Map(names.map((u) => [u, 0.8 + 0.45 * rand()]));
  const d = study({ competencies: comps, goals: [goal({ competencies: names, target_date: at(EXAM).slice(0, 10), daily_budget_min: BUDGET, desired_retention: TARGET })] });
  const logs: DayLog[] = [];
  const atReview: Run["atReview"] = [];

  for (let day = 0; day < DAYS; day++) {
    const session = `ses_${String(day).padStart(8, "0")}`;
    let minute = 0;
    const retrieved = new Set<string>();
    /** The true probability of recall for `unit` right now: the known curve, at the unit's hidden stability. */
    const truth = (unit: string): { p: number; capped: boolean } => {
      const s = memoryStates(d, { now: new Date(at(day, minute)), encompass: o.real }).get(unit);
      if (!s?.s || !s.last_first_try_at) return { p: 0.5, capped: false };
      const elapsed = (Date.parse(at(day, minute)) - Date.parse(s.last_first_try_at)) / 86_400_000;
      return { p: retrievability(DEFAULT_MODEL, elapsed, s.s * factor.get(unit)!), capped: s.deadline_capped };
    };
    const pRecall = (unit: string): number => truth(unit).p;
    const review = (unit: string, p: number): boolean => {
      const recalled = rand() < p;
      d.reviews.push(rev(at(day, minute), recalled ? "recalled" : "forgot", { competency: unit, session_id: session }));
      retrieved.add(unit);
      minute += 2;
      return recalled;
    };
    const views = (t: Date) => { const trials = trialsOf(d); const states = memoryStates(d, { now: t, encompass: o.assumed }, trials); return { trials, states, progress: progress(d, undefined, { trials, states }) }; };
    const p = plan(d, { now: new Date(at(day)), horizon: "today", session_id: session }, views(new Date(at(day))));
    for (const b of p.blocks) {
      for (const e of b.entries) {
        if (b.kind === "opening_retrieval" || b.kind === "closing_retrieval") { minute += e.est_min; continue; } // free recall: not scheduled
        if (REVIEWS.has(e.rule)) {
          const first = !retrieved.has(e.target);
          const { p: pr, capped } = truth(e.target);
          const ok = review(e.target, pr);
          if (first && e.rule === "due_review") atReview.push({ day, unit: e.target, p: pr, recalled: ok, capped });
        } else if (e.part === 1) {
          // Part 1 of a split unit: the worked example, then one retrieval of its key step.
          minute += e.est_min - 2;
          review(e.target, 1);
        } else if (e.rule === "new" || e.rule === "prerequisite") {
          // Prequestion and worked example, then three spaced correct retrievals in the session (acquisition).
          minute += 6;
          for (let k = 0; k < 3; k++) { review(e.target, 1); minute += 1; }
        } else if (e.rule === "drill") {
          for (let k = 0; k < 3; k++) review(e.target, 0.85);
        } else if (e.rule === "ladder" || e.rule === "open_activity" || e.rule === "reteach") {
          // A full problem on the unit (or a leech's re-teach): an assessed retrieval.
          const ok = rand() < pRecall(e.target);
          const a = act({ competencies: [e.target], created_at: at(day, minute) });
          const t = attempt(a, at(day, minute + 10), { session_id: session, self_assessment: { confidence_pct: 70 } } as never);
          d.activities.push(a);
          d.attempts.push(t);
          d.assessments.push(asm(a, at(day, minute + 12), { attempt_ids: [t.id], ...(ok ? {} : { outcome: "does_not_meet", misconceptions: [] }) }));
          retrieved.add(e.target);
          minute += e.est_min;
        }
      }
    }
    // Successive relearning: re-plan within the session until nothing is left failed (a few rounds at most).
    for (let round = 0; round < 5; round++) {
      const again = plan(d, { now: new Date(at(day, minute)), horizon: "next", session_id: session }, views(new Date(at(day, minute))));
      const e = again.blocks[0]?.entries[0];
      if (!e || e.rule !== "requeue") break;
      review(e.target, 0.9);
    }
    const triage = p.deferred.some((x) => x.rule === "due_review" && x.deferred_reason === "backlog");
    logs.push({ day, plan: p, spent: minute, triage, retrieved });
  }
  return { logs, atReview, d, examDay: EXAM };
}

describe("simulation (§20.2)", () => {
  const runs = [1, 2, 3].map((seed) => simulate(seed));

  it("keeps measured retention at review between 0.85 and 0.93 at the 0.9 target", () => {
    // Reviews pulled early by a target date (§7.3 deadline cap) are excluded: they are meant to land above the target.
    const free = runs.flatMap((r) => r.atReview.filter((x) => !x.capped));
    const capped = runs.flatMap((r) => r.atReview.filter((x) => x.capped));
    const rate = (xs: typeof free) => xs.filter((x) => x.recalled).length / xs.length;
    const expected = free.reduce((s, x) => s + x.p, 0) / free.length;
    console.log(`retention at review: ${rate(free).toFixed(3)} measured, ${expected.toFixed(3)} expected over ${free.length} scheduled reviews; ${rate(capped).toFixed(3)} over ${capped.length} deadline-capped ones`);
    expect(free.length).toBeGreaterThan(150);
    expect(rate(free)).toBeGreaterThanOrEqual(0.85);
    expect(rate(free)).toBeLessThanOrEqual(0.93);
    expect(rate(capped)).toBeGreaterThanOrEqual(0.85); // capping only ever raises recall
  });

  it("never plans more than 10% over the 20-minute budget outside triage days", () => {
    for (const r of runs) {
      for (const l of r.logs) if (!l.triage) expect(l.plan.est_min, `day ${l.day}`).toBeLessThanOrEqual(BUDGET * 1.1);
      const over = r.logs.filter((l) => !l.triage && l.spent > BUDGET * 1.1 + 2 * 3); // a few requeue retries
      expect(over.map((l) => l.day)).toEqual([]);
    }
  });

  it("introduces new material steadily and retrieves every learned unit in the two days before the exam", () => {
    for (const r of runs) {
      const learned = new Set(r.d.reviews.filter((x) => Date.parse(x.performed_at) < Date.parse(at(r.examDay - 2))).map((x) => x.competency));
      const window = new Set([...r.logs[r.examDay - 2]!.retrieved, ...r.logs[r.examDay - 1]!.retrieved]);
      console.log(`exam: ${learned.size} units learned by day ${r.examDay - 2}, ${[...learned].filter((u) => window.has(u)).length} retrieved in days ${r.examDay - 2}-${r.examDay - 1}`);
      expect(learned.size).toBeGreaterThanOrEqual(12);
      expect([...learned].filter((u) => !window.has(u))).toEqual([]);
      // The two days before the target are retrieval only.
      for (const day of [r.examDay - 2, r.examDay - 1]) expect(r.logs[day]!.plan.blocks.some((b) => b.kind === "new")).toBe(false);
    }
  });

  it("with prerequisite chains, implicit credit saves separate prerequisite reviews without losing retention (§9.7)", () => {
    const prereqs = new Set(Array.from({ length: UNITS }, (_, i) => i).filter((i) => i % 3 < 2).map((i) => `u${String(i).padStart(2, "0")}`));
    const reviewsOf = (r: Run) => r.logs.flatMap((l) => l.plan.blocks.flatMap((b) => b.entries)).filter((e) => e.rule === "due_review" && prereqs.has(e.target)).length;
    const rate = (r: Run) => { const xs = r.atReview.filter((x) => !x.capped); return { k: xs.filter((x) => x.recalled).length, n: xs.length, p: xs.reduce((s, x) => s + x.p, 0) }; };
    let off = 0, on = 0;
    const kept = { k: 0, n: 0, p: 0 }, base = { k: 0, n: 0, p: 0 };
    for (const seed of [1, 2, 3]) {
      // Without credit, and with the scheduler assuming twice the credit the learner really gets.
      const a = simulate(seed, { chains: true, assumed: 0, real: ENCOMPASS / 2 });
      const b = simulate(seed, { chains: true, assumed: ENCOMPASS, real: ENCOMPASS / 2 });
      off += reviewsOf(a); on += reviewsOf(b);
      for (const [acc, r] of [[base, a], [kept, b]] as const) { const x = rate(r); acc.k += x.k; acc.n += x.n; acc.p += x.p; }
    }
    console.log(`prerequisite reviews: ${off} without implicit credit, ${on} with it; retention at review ${(base.k / base.n).toFixed(3)} → ${(kept.k / kept.n).toFixed(3)} (expected ${(base.p / base.n).toFixed(3)} → ${(kept.p / kept.n).toFixed(3)})`);
    expect(on).toBeLessThan(off);
    expect(kept.p / kept.n).toBeGreaterThanOrEqual(0.85);
    expect(kept.p / kept.n).toBeGreaterThanOrEqual(base.p / base.n - 0.03);
  });

  it("a learner whose forgetting follows the default weights reads as calibrated and on target in the outcomes view", () => {
    for (const r of runs) {
      // The four weeks to day 35: the busiest stretch of reviews before the exam date starts pulling them early.
      const end = new Date(at(35));
      const trials = trialsOf(r.d);
      const o = outcomes(r.d, trials, memoryStates(r.d, { now: end }, trials), end, 4, () => undefined);
      const cal = o.retention.calibration_4w;
      console.log(`outcomes: retention ${o.retention.observed.text} (predicted ${o.retention.predicted}, ${o.retention.verdict}); rmse_bins ${cal?.rmse_bins} over ${cal?.bins.reduce((s, b) => s + b.n, 0)}`);
      expect(cal).not.toBeNull();
      expect(cal!.rmse_bins).toBeLessThan(0.1);
      expect(o.retention.verdict).toBe("on_target");
    }
  });
});
