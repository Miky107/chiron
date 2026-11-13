import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { assessment, harness, type Harness } from "./helpers/harness.js";

let h: Harness;
const activity = async (competencies = ["c"]) => (await h.data("chiron_activity_create", { title: "t", kind: "programming", goal: "g", success_condition: "s", competencies })).activity.id as string;
const attempt = async (activity_id: string, over: Record<string, unknown> = {}) =>
  h.data("chiron_attempt_record", { activity_id, type: "code", summary: "s", fidelity: "summary", assistance_level: "none", assistance_evidence: "observed", ...over });
const write = async (rel: string, text: string) => { await fs.mkdir(path.dirname(path.join(h.dir, rel)), { recursive: true }); await fs.writeFile(path.join(h.dir, rel), text); };
async function fakePath(...exes: string[]): Promise<string> {
  const bin = await fs.mkdtemp(path.join(os.tmpdir(), "chiron-bin-"));
  for (const e of exes) await fs.writeFile(path.join(bin, e), "", { mode: 0o755 });
  return bin;
}

beforeEach(async () => {
  h = await harness();
  await h.data("chiron_competency_upsert", { id: "c", name: "C" });
});

describe("reference copies (§8.3)", () => {
  const reference = [
    "def evens(numbers):",
    "    return [n for n in numbers if n % 2 == 0 and n is not None]",
    "",
    "def double_all(numbers):",
    "    return [n * 2 for n in numbers]",
    "",
  ].join("\n");
  async function lab() {
    h.rt.env = { PATH: await fakePath("python3") };
    return h.data("chiron_lab_create", {
      competency: "c", format: "kata", dir: "lc", files: [
        { path: "requirements.txt", content: "pytest\n", visibility: "learner" },
        { path: "lc.py", content: "def evens(numbers):\n    pass\n\ndef double_all(numbers):\n    pass\n", visibility: "learner" },
        { path: "hidden_check.py", content: "from lc import evens\n\ndef test_e():\n    assert evens([1, 2]) == [2]\n", visibility: "hidden" },
        { path: "lc_reference.py", content: reference, visibility: "reference" },
      ],
    });
  }

  it("flags lab work holding one reference definition's body, with no item_id, and spares short canonical lines", async () => {
    await lab();
    const a = await activity();
    await write("lc/lc.py", 'def evens(numbers):\n    """Keep the even ones."""\n    return [n for n in numbers if n % 2 == 0 and n is not None]\n\ndef double_all(numbers):\n    pass\n');
    const copied = await attempt(a, { artifacts: [{ path: "lc/lc.py" }] });
    expect(copied).toMatchObject({ assistance: { level: "generated" }, matches_reference: true });
    await write("lc/lc.py", 'def evens(numbers):\n    pass\n\ndef double_all(numbers):\n    """Double each."""\n    return [n * 2 for n in numbers]\n');
    const own = await attempt(await activity(), { artifacts: [{ path: "lc/lc.py" }] });
    expect(own.assistance.level).toBe("none");
    expect(own.matches_reference).toBeUndefined();
  });

  it("names non-standard hidden pytest files in the hidden command and warns about uncollected visible checks", async () => {
    h.rt.env = { PATH: await fakePath("python3") };
    const r = await h.data("chiron_lab_create", {
      competency: "c", format: "kata", dir: "lx", files: [
        { path: "requirements.txt", content: "pytest\n", visibility: "learner" },
        { path: "lx.py", content: "def f():\n    pass\n", visibility: "learner" },
        { path: "check_examples.py", content: "def test_a():\n    pass\n", visibility: "learner" },
        { path: "hidden_check.py", content: "def test_b():\n    pass\n", visibility: "hidden" },
      ],
    });
    expect(r.hidden_test_command).toMatch(/pytest \S+\/hidden\/hidden_check\.py$/);
    expect(r.warnings.join(" ")).toMatch(/check_examples\.py will not run/);
  });

  it("checks the activity's agent rubric references when item_id is missing", async () => {
    const ref = "def clamp(x, lo, hi):\n    return lo if x < lo else hi if x > hi else x";
    await h.data("chiron_item_upsert", { item: { competency: "c", kind: "problem", prompt: "clamp", author: "agent", check: { mode: "rubric", key_ideas: ["bounds"], reference: ref } } });
    const r = await attempt(await activity(), { summary: ref, fidelity: "verbatim" });
    expect(r).toMatchObject({ assistance: { level: "generated" }, matches_reference: true });
  });
});

describe("attempt labels", () => {
  it("says where item ids go and warns on user_reported help with no quote", async () => {
    const it1 = await h.data("chiron_item_upsert", { item: { competency: "c", kind: "recall", prompt: "2+2?", author: "agent", check: { mode: "exact", answer: "4" } } });
    const e = await h.call("chiron_attempt_record", { activity_id: it1.item_id, type: "retrieval", summary: "4", fidelity: "verbatim", assistance_level: "none", assistance_evidence: "unknown" });
    expect(e.error).toMatchObject({ code: "NOT_FOUND", hint: expect.stringMatching(/item_id/) });
    const r = await attempt(await activity(), { assistance_evidence: "user_reported" });
    expect(r.warnings.join(" ")).toMatch(/quote what the learner said/);
    const q = await attempt(await activity(), { assistance_evidence: "user_reported", assistance_notes: "learner: 'no help'" });
    expect(q.warnings.join(" ")).not.toMatch(/quote what the learner said/);
  });
});

describe("hint ladder (§8.3)", () => {
  it("warns on a skipped rung and corrects after_attempt when nothing was tried", async () => {
    const a = await activity();
    const first = await h.data("chiron_hint_record", { activity_id: a, rung: 2, summary: "name the idea", after_attempt: true });
    expect(first.after_attempt).toBe(false);
    expect(first.warnings.join(" ")).toMatch(/rung/);
    await attempt(a);
    const next = await h.data("chiron_hint_record", { activity_id: a, rung: 3, summary: "partial step", after_attempt: true });
    expect(next.after_attempt).toBe(true);
    expect(next.warning).toBeUndefined();
    expect((await h.data("chiron_hint_record", { activity_id: a, rung: 0, summary: "restate" })).warning).toBeUndefined();
  });
});

describe("items (§8.4)", () => {
  const exact = { competency: "c", kind: "recall", prompt: "2+2?", check: { mode: "exact", answer: "4" }, author: "agent" };
  it("stores a new agent item unvetted even when vetted is passed, until the learner has tried it", async () => {
    const it1 = await h.data("chiron_item_upsert", { item: { ...exact, vetted: true } });
    expect(it1.vetted).toBe(false);
    expect(it1.warnings.join(" ")).toMatch(/unvetted until a learner's try/);
    const early = await h.data("chiron_item_upsert", { item_id: it1.item_id, item: { ...exact, vetted: true } });
    expect(early.vetted).toBe(false);
    await h.data("chiron_review_record", { competency: "c", item_id: early.item_id, outcome: "recalled" });
    expect((await h.data("chiron_item_upsert", { item_id: early.item_id, item: { ...exact, vetted: true } })).vetted).toBe(true);
  });
  it("refuses to reveal after a blank try, requeues a variant on reveal, and asks for variants below three", async () => {
    const a = await h.data("chiron_item_upsert", { item: exact });
    const b = await h.data("chiron_item_upsert", { item: { ...exact, prompt: "3+1?" } });
    expect((await h.error("chiron_item_check", { item_id: a.item_id, response: "  ", reveal: true })).code).toBe("REVEAL_BEFORE_ATTEMPT");
    const wrong = await h.data("chiron_item_check", { item_id: a.item_id, response: "5" });
    expect(wrong.requeue).toEqual({ item_id: a.item_id, author_variant: true });
    const shown = await h.data("chiron_item_check", { item_id: a.item_id, response: "5", reveal: true });
    expect(shown.requeue).toEqual({ item_id: b.item_id, author_variant: true });
    await h.data("chiron_item_upsert", { item: { ...exact, prompt: "1+3?" } });
    expect((await h.data("chiron_item_check", { item_id: a.item_id, response: "6" })).requeue.author_variant).toBeUndefined();
  });
});

describe("item checks are reviews of record (G4)", () => {
  const exact = { competency: "c", kind: "recall", prompt: "2+2?", check: { mode: "exact", answer: "4" }, author: "agent" };
  it("records a review per checked answer in a session, so a reveal requeues in the next plan", async () => {
    const s = (await h.data("chiron_session_start", {})).session.id;
    const a = await h.data("chiron_item_upsert", { item: exact });
    const ok = await h.data("chiron_item_check", { item_id: a.item_id, response: "4", session_id: s, confidence_pct: 70 });
    expect(ok).toMatchObject({ verdict: "correct", review: { outcome: "recalled", counted_as_first_try: true } });
    h.at(0.01);
    const shown = await h.data("chiron_item_check", { item_id: a.item_id, reveal: true, session_id: s });
    expect(shown.review).toMatchObject({ outcome: "forgot" });
    const p = await h.data("chiron_plan", { horizon: "today", session_id: s });
    expect(p.blocks.flatMap((b: any) => b.entries).some((e: any) => e.rule === "requeue" && e.target === "c")).toBe(true);
    const rows = (await h.data("chiron_export", { format: "ndjson" })).content.split("\n").map((l: string) => JSON.parse(l)).filter((r: any) => r.kind === "review");
    expect(rows.map((r: any) => [r.outcome, r.hint_rung, r.confidence_pct])).toEqual([["recalled", 0, 70], ["forgot", 4, undefined]]);
  });
  it("records nothing without a session, and asks for a misconception on a confident wrong answer", async () => {
    const a = await h.data("chiron_item_upsert", { item: exact });
    expect((await h.data("chiron_item_check", { item_id: a.item_id, response: "5" })).recorded).toMatch(/pass session_id/);
    const s = (await h.data("chiron_session_start", {})).session.id;
    expect((await h.error("chiron_item_check", { item_id: a.item_id, response: "5", session_id: s, confidence_pct: 90 })).code).toBe("MISCONCEPTION_REQUIRED");
    const r = await h.data("chiron_item_check", { item_id: a.item_id, response: "5", session_id: s, confidence_pct: 90, misconception_tag: "adds-one" });
    expect(r.review.outcome).toBe("forgot");
  });
});

describe("item hints are not tries (G6)", () => {
  const exact = { competency: "c", kind: "recall", prompt: "2+2?", check: { mode: "exact", answer: "4" }, author: "agent" };
  it("stores an item hint claimed after an attempt as before one when no try is on record, and never vets from it", async () => {
    const a = await h.data("chiron_item_upsert", { item: exact });
    const hint = await h.data("chiron_hint_record", { item_id: a.item_id, rung: 1, requested_by: "learner", after_attempt: true, summary: "think of counting" });
    expect(hint.after_attempt).toBe(false);
    expect(hint.warning).toMatch(/no try is recorded on this item/);
    expect((await h.data("chiron_item_upsert", { item_id: a.item_id, item: { ...exact, vetted: true } })).vetted).toBe(false);
  });
  it("accepts the hint after a recorded check, and vets after it", async () => {
    const s = (await h.data("chiron_session_start", {})).session.id;
    const a = await h.data("chiron_item_upsert", { item: exact });
    await h.data("chiron_item_check", { item_id: a.item_id, response: "5", session_id: s });
    expect((await h.data("chiron_hint_record", { item_id: a.item_id, session_id: s, rung: 1, requested_by: "learner", after_attempt: true, summary: "count" })).after_attempt).toBe(true);
    expect((await h.data("chiron_item_upsert", { item_id: a.item_id, item: { ...exact, vetted: true } })).vetted).toBe(true);
  });
});

describe("assessment levels", () => {
  it("caps a guessed right answer without assessed reasoning below independent_solution", async () => {
    const a = await activity();
    const at = (await attempt(a, { self_confidence: 20 })).attempt_id;
    const na = { status: "not_assessed", basis: "unknown", check_ids: [] };
    const guess = assessment({ dimensions: { correctness: { status: "meets", basis: "model_judgment", check_ids: [] }, reasoning: na, transfer: na, independent_verification: na } });
    expect((await h.error("chiron_assessment_record", { activity_id: a, attempt_ids: [at], assessment: guess })).code).toBe("RULE_VIOLATION");
    expect((await h.data("chiron_assessment_record", { activity_id: a, attempt_ids: [at], assessment: { ...guess, level_demonstrated: "guided_application" } })).assessment).toBeDefined();
    const b = await activity();
    const sure = (await attempt(b, { self_confidence: 80 })).attempt_id;
    expect((await h.call("chiron_assessment_record", { activity_id: b, attempt_ids: [sure], assessment: guess })).ok).toBe(true);
  });
});

describe("project selection", () => {
  it("tells the agent to ask the learner for the folder when a path has no project", async () => {
    const empty = await fs.mkdtemp(path.join(os.tmpdir(), "chiron-empty-"));
    const e = await h.error("chiron_project_status", { project_root: empty });
    expect(e).toMatchObject({ code: "PROJECT_NOT_FOUND", hint: expect.stringMatching(/Ask the learner which existing folder.*never default to the current directory/) });
  });
});

describe("outcomes say only what was measured", () => {
  it("uses no streak wording, and leaves minutes null rather than 0 while no session has an end", async () => {
    await h.data("chiron_goal_set", { title: "g", competencies: ["c"], target_date: "2026-04-30" });
    const ses = (await h.data("chiron_session_start", { planned_min: 20 })).session.id as string;
    for (const t of [0, 0.01, 0.02]) { h.at(t); await h.data("chiron_review_record", { competency: "c", outcome: "recalled", session_id: ses }); }
    h.at(2); await h.data("chiron_review_record", { competency: "c", outcome: "recalled" });
    const open = await h.data("chiron_progress", { view: "outcomes" });
    expect(open.effort).toMatchObject({ minutes: null, planned_minutes: 20, min_per_retained: null });
    expect(open.summary).not.toMatch(/\d+ min/);
    await h.data("chiron_session_end", { session_id: ses });
    const ended = await h.data("chiron_progress", { view: "outcomes" });
    expect(typeof ended.effort.minutes).toBe("number");
    for (const o of [open, ended]) expect(JSON.stringify(o)).not.toMatch(/streak|in a row|days running|points|\bXP\b|grade [A-F]\b/i);
  });
});
