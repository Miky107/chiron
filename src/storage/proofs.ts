import { ChironError } from "../core/errors.js";
import type { Item, SourceRef } from "../domain/schema.js";
import type { Ctx } from "./records.js";
import { createActivity, readCompetencies } from "./store.js";
import { upsertItem } from "./study.js";
import { onPath } from "./toolchain.js";

// Proof practice (design §13.1, LEARNING_SCIENCE.md §18). A new proof is learned in a fixed order across sessions:
// explain each line of a worked proof, rebuild it from a faded skeleton, produce it whole, then find the flaw in a
// broken variant. Each stage is an activity linked by `follows`; the rebuild, key-idea and flaw stages get items
// whose keys stay with the agent (rubric checks), so the learner never sees the answer before trying.

export interface ProofStep { claim: string; justification: string }
export interface ProofInput {
  competency: string;
  title: string;
  statement: string;
  steps: ProofStep[];
  key_idea: string;
  /** Steps whose claim is blanked in the skeleton (0-based). Default: every other step, starting with the second. */
  blank_steps?: number[] | undefined;
  flawed?: { steps: ProofStep[]; flaw_step: number; flaw_reason: string } | undefined;
  sources?: SourceRef[] | undefined;
}

const STAGES = [
  { step: "Explain", scaffold: "worked_example", goal: "Read the proof and, for each line, say which earlier line or definition justifies it.", success: "Every line has a correct justification in the learner's own words." },
  { step: "Rebuild", scaffold: "completion", goal: "Fill the missing lines and justifications of the proof skeleton without looking at the full proof.", success: "Every blank is filled with a valid step and its reason." },
  { step: "Produce", scaffold: "full_problem", goal: "Write the whole proof from the statement alone.", success: "A complete proof in which every step follows from earlier ones or from stated definitions." },
  { step: "Validate", scaffold: "full_problem", goal: "Find the step where the given proof goes wrong and explain why it fails.", success: "The learner names the faulty step and the precise reason it does not follow." },
] as const;

const numbered = (steps: ProofStep[], show: (i: number) => { claim: boolean; why: boolean }) =>
  steps.map((s, i) => { const v = show(i); return `${i + 1}. ${v.claim ? s.claim : "_____"}  [${v.why ? s.justification : "why?"}]`; }).join("\n");

/** Create the four-stage ladder for one proof: activities linked by `follows`, plus key-idea, rebuild and flaw items. */
export async function createProofLadder(ctx: Ctx, i: ProofInput) {
  if (i.steps.length < 2) throw new ChironError("INVALID_INPUT", "a proof ladder needs at least two steps");
  const blanks = new Set(i.blank_steps ?? i.steps.map((_, k) => k).filter((k) => k % 2 === 1));
  for (const b of blanks) if (b < 0 || b >= i.steps.length) throw new ChironError("INVALID_INPUT", `blank_steps: no step ${b} (the proof has ${i.steps.length})`);
  if (i.flawed && (i.flawed.flaw_step < 0 || i.flawed.flaw_step >= i.flawed.steps.length)) throw new ChironError("INVALID_INPUT", `flawed.flaw_step: no step ${i.flawed.flaw_step}`);

  const warnings: string[] = [];
  if (!(await readCompetencies(ctx))[i.competency]) warnings.push(`competency "${i.competency}" is not defined yet; add it with chiron_competency_upsert`);
  const family = `proof-${i.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "proof"}`;
  const sources = i.sources ?? [];

  const activities: string[] = [];
  let prev: string | undefined;
  for (const s of i.flawed ? STAGES : STAGES.slice(0, 3)) {
    const r = await createActivity(ctx, {
      title: `${s.step}: ${i.title}`.slice(0, 300), kind: "math", role: "practice", scaffold: s.scaffold, goal: s.goal, success_condition: s.success,
      competencies: [i.competency], uncategorized: false, sources, relations: prev ? { follows: prev } : {},
    } as never);
    prev = r.activity.id;
    activities.push(prev);
  }

  const item = async (kind: Item["kind"], prompt: string, key: string[], reference: string, scaffold: Item["scaffold"]) =>
    (await upsertItem(ctx, { item: { competency: i.competency, kind, prompt, family, surface: [], transfer_distance: "same", scaffold, schedule: "competency", author: "agent", sources, external_refs: [], retired: false, check: { mode: "rubric", key_ideas: key, reference: reference.slice(0, 4000) } } as never })).item_id;
  const full = numbered(i.steps, () => ({ claim: true, why: true }));
  const items: Record<string, string> = {};
  items["key_idea"] = await item("key_idea", `In one sentence, what is the key idea of the proof that ${i.statement}?`, [i.key_idea], full, "full_problem");
  items["proof_reconstruction"] = await item(
    "proof_reconstruction",
    `Prove: ${i.statement}\nFill every blank and every [why?]:\n${numbered(i.steps, (k) => ({ claim: !blanks.has(k), why: false }))}`,
    i.steps.flatMap((s, k) => [...(blanks.has(k) ? [`step ${k + 1}: ${s.claim}`] : []), `step ${k + 1} because ${s.justification}`]).slice(0, 20),
    full, "completion",
  );
  if (i.flawed) {
    items["proof_validation"] = await item(
      "proof_validation",
      `This "proof" that ${i.statement} contains an error. Name the faulty step and explain why it does not follow.\n${numbered(i.flawed.steps, () => ({ claim: true, why: true }))}`,
      [`the faulty step is step ${i.flawed.flaw_step + 1}`, i.flawed.flaw_reason], full, "full_problem",
    );
  } else warnings.push("no flawed variant: add one (flawed) once the rebuild succeeds, so the learner also practises checking proofs");

  const python = await onPath("python3", ctx.rt.env, ctx.rt.platform);
  return {
    family, activities, items, warnings,
    sequence: "explain (worked example) → rebuild (faded skeleton) → produce (full proof) → validate (flawed variant), one stage per session; the planner follows the chain",
    symbolic_check: python
      ? "for algebraic steps, check equivalence with a CAS if one is installed (e.g. python3 with sympy), else by numeric sampling at 5 or more points in the domain; record it as a derivation_check or numeric_check with the command and output hash"
      : "no python3 on PATH: check algebraic steps by numeric sampling at 5 or more points, or record basis model_judgment and list the step under unverified",
    note: "Items are agent-written and unvetted until the learner or a check confirms the key. Rubric keys go to you only through chiron_item_check.",
  };
}
