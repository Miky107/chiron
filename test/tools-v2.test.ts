import { beforeEach, describe, expect, it } from "vitest";
import { TOOLS } from "../src/tools/registry.js";
import { assessment, failing, harness, type Harness } from "./helpers/harness.js";

let h: Harness;
const activity = async (competencies = ["c"]) => (await h.data("chiron_activity_create", { title: "t", kind: "programming", goal: "g", success_condition: "s", competencies })).activity.id as string;
const attempt = async (activity_id: string, over: Record<string, unknown> = {}) =>
  h.data("chiron_attempt_record", { activity_id, type: "code", summary: "s", fidelity: "summary", assistance_level: "none", assistance_evidence: "observed", ...over });

beforeEach(async () => {
  h = await harness();
  await h.data("chiron_competency_upsert", { id: "c", name: "C" });
  await h.data("chiron_competency_upsert", { id: "d", name: "D" });
});

describe("goals and sessions", () => {
  it("creates and revises a goal; the planner uses it", async () => {
    const g = await h.data("chiron_goal_set", { title: "Learn", competencies: ["c", "d"], daily_budget_min: 30, intention_when: "after lunch" });
    expect(g.created).toBe(true);
    expect(g.warnings).toEqual([]);
    const r = await h.data("chiron_goal_set", { goal_id: g.goal.id, daily_budget_min: 45 });
    expect(r.goal).toMatchObject({ supersedes: g.goal.id, title: "Learn", daily_budget_min: 45, intention: { when: "after lunch" } });
    expect((await h.data("chiron_plan", { horizon: "today" })).budget_min).toBe(45);
    expect((await h.error("chiron_goal_set", { goal_id: "gol_zzzzzzzz" })).code).toBe("GOAL_NOT_FOUND");
  });
  it("starts, resumes, closes stale sessions as inferred, and ends with warnings", async () => {
    const s1 = await h.data("chiron_session_start", { host: "cli" });
    expect(s1.resumed).toBe(false);
    expect(s1.plan.horizon).toBe("today");
    h.at(0.05);
    expect((await h.data("chiron_session_start", { host: "cli" })).resumed).toBe(true);
    h.at(1);
    const s2 = await h.data("chiron_session_start", { host: "cli" });
    expect(s2.closed_inferred).toBe(s1.session.id);
    expect((await h.error("chiron_session_end", { session_id: s1.session.id })).code).toBe("SESSION_NOT_OPEN");
    h.at(1.02);
    const end = await h.data("chiron_session_end", { session_id: s2.session.id, learner_share: 0.1 });
    expect(end.minutes).toBeCloseTo(28.8, 0);
    expect(end.warnings.join(" ")).toMatch(/next intention/);
    expect(end.warnings.join(" ")).toMatch(/10%/);
  });
});

describe("hint ladder (§8.3)", () => {
  it("derives assistance from recorded hints and flags same-day retries", async () => {
    const a = await activity();
    const ses = (await h.data("chiron_session_start", {})).session.id;
    const hint = await h.data("chiron_hint_record", { session_id: ses, activity_id: a, rung: 2, summary: "try a loop" });
    expect(hint).toMatchObject({ rung_name: "strategy", implies: "hint" });
    const r = await attempt(a, { session_id: ses, hints: 0, assistance_level: "none" });
    expect(r.assistance).toEqual({ level: "hint", derived_from_hints: true });
    expect(r.hint_max_rung).toBe(2);
    expect(r.first_try).toBe(true);
    const again = await attempt(a, { session_id: ses });
    expect(again.assistance.level).toBe("none"); // hints before the previous attempt do not carry over
    expect(again.first_try).toBe(false);
  });
  it("warns on a bottom-out hint before any attempt and labels the attempt generated", async () => {
    const a = await activity();
    expect((await h.data("chiron_hint_record", { activity_id: a, rung: 4, summary: "answer" })).warning).toMatch(/bottom-out/);
    expect((await attempt(a)).assistance.level).toBe("generated");
  });
});

describe("reviews (§9, §11)", () => {
  it("requires a misconception for a confident error and schedules a hypercorrection follow-up", async () => {
    expect((await h.error("chiron_review_record", { competency: "c", outcome: "forgot", confidence: 90 })).code).toBe("MISCONCEPTION_REQUIRED");
    const r = await h.data("chiron_review_record", { competency: "c", outcome: "forgot", confidence: 90, misconception_tag: "off-by-one" });
    expect(r).toMatchObject({ grade: 1, counted_as_first_try: true, requeue: true });
    expect(r.hypercorrect_due_at).toBeDefined();
    expect(r.state.status).toBe("learning");
  });
  it("records a revealed answer as forgot", async () => {
    const r = await h.data("chiron_review_record", { competency: "c", outcome: "recalled", hint_rung: 4 });
    expect(r.review.outcome).toBe("forgot");
    expect(r.warnings.join(" ")).toMatch(/recorded as "forgot"/);
  });
  it("accepts Easy only for unaided recall", async () => {
    expect((await h.data("chiron_review_record", { competency: "c", outcome: "recalled", accept_easy: true, hint_rung: 1, assistance: "hint" })).review.easy_accepted).toBe(false);
    expect((await h.data("chiron_review_record", { competency: "d", outcome: "recalled", accept_easy: true })).grade).toBe(4);
  });
});

describe("items (§8.4, §10.4)", () => {
  it("records work that contains an agent-written reference verbatim as generated, whatever was declared", async () => {
    const fs = await import("node:fs/promises");
    const path = await import("node:path");
    const ref = "SELECT c.name, o.total FROM customers c INNER JOIN orders o ON o.customer_id = c.id;";
    const it1 = await h.data("chiron_item_upsert", { item: { competency: "c", kind: "problem", prompt: "join", author: "agent", check: { mode: "rubric", key_ideas: ["join on the key"], reference: ref } } });
    await fs.writeFile(path.join(h.dir, "q.sql"), "select c.name,  o.total\nfrom customers c inner join orders o on o.customer_id = c.id\n");
    const a = await attempt(await activity(), { item_id: it1.item_id, fidelity: "files_only", assistance_evidence: "user_reported", artifacts: [{ path: "q.sql" }] });
    expect(a.assistance.level).toBe("generated");
    expect(a.matches_reference).toBe(true);
    expect(a.warnings.join(" ")).toMatch(/reference solution verbatim/);
    expect(a.attempt.assistance.notes).toMatch(/verbatim/);
    await fs.writeFile(path.join(h.dir, "own.sql"), "select name, total from customers join orders using (customer_id)\n");
    const b = await attempt(await activity(), { item_id: it1.item_id, fidelity: "files_only", artifacts: [{ path: "own.sql" }] });
    expect(b.assistance.level).toBe("none");
    expect(b.matches_reference).toBeUndefined();
  });
  const exact = { competency: "c", kind: "recall", prompt: "2+2?", check: { mode: "exact", answer: "4" }, author: "agent" };
  it("stores agent items unvetted, checks without revealing, and reveals only after a try", async () => {
    const it1 = await h.data("chiron_item_upsert", { item: exact });
    expect(it1).toMatchObject({ created: true, vetted: false });
    expect(it1.warnings.length).toBeGreaterThan(0);
    expect((await h.error("chiron_item_check", { item_id: it1.item_id, reveal: true })).code).toBe("REVEAL_BEFORE_ATTEMPT");
    const wrong = await h.data("chiron_item_check", { item_id: it1.item_id, response: "5" });
    expect(wrong).toMatchObject({ verdict: "incorrect", requeue: { item_id: it1.item_id, author_variant: true } });
    expect(JSON.stringify(wrong)).not.toContain('"4"');
    const s = (await h.data("chiron_session_start", {})).session.id;
    const shown = await h.data("chiron_item_check", { item_id: it1.item_id, response: "5", reveal: true, session_id: s });
    expect(shown.revealed).toBe("4");
    expect((await h.data("chiron_export", { format: "ndjson" })).content).toMatch(/"kind":"hint".*"rung":4/);
    const rev = await h.data("chiron_item_upsert", { item_id: it1.item_id, item: { ...exact, vetted: true } });
    expect(rev).toMatchObject({ created: false, vetted: true, supersedes: it1.item_id });
  });
  it("builds a practice set from stored items, capped per competency", async () => {
    for (const c of ["c", "d"]) for (const p of ["p1", "p2", "p3"]) await h.data("chiron_item_upsert", { item: { ...exact, competency: c, prompt: `${c}-${p}`, author: "learner" } });
    const set = await h.data("chiron_practice_set", { competencies: ["c", "d"], size: 4 });
    expect(set.items).toHaveLength(4);
    expect(set.items.filter((x: any) => x.competency === "c")).toHaveLength(2);
    expect(set.mode).toBe("blocked"); // neither unit is known yet
  });
});

describe("corrections and audit bugs (§18)", () => {
  it("supersedes an attempt and flags assessments that cite it (bug 6)", async () => {
    const a = await activity();
    const at = (await attempt(a)).attempt_id;
    const asm = (await h.data("chiron_assessment_record", { activity_id: a, attempt_ids: [at], assessment: assessment() })).assessment.id;
    const s = await h.data("chiron_attempt_supersede", { attempt_id: at, reason: "entered_in_error" });
    expect(s.affected_assessments).toEqual([asm]);
    expect((await h.data("chiron_attempt_supersede", { attempt_id: at, reason: "duplicate" })).already).toBe(true);
    expect((await h.data("chiron_progress")).cites_superseded).toEqual([asm]);
    const rows = (await h.data("chiron_export", { format: "ndjson" })).content.split("\n").map((l: string) => JSON.parse(l));
    expect(rows.find((r: any) => r.kind === "attempt" && r.id === at)).toMatchObject({ superseded: true });
    expect(rows.find((r: any) => r.kind === "attempt_supersede")).toMatchObject({ attempt_id: at });
    expect(rows.find((r: any) => r.kind === "assessment" && r.id === asm)).toMatchObject({ cites_superseded: true });
  });
  it("closes an activity so the planner stops offering it", async () => {
    const a = await activity();
    expect((await h.data("chiron_plan", { horizon: "next" })).blocks[0].entries[0].activity_id).toBe(a);
    expect(await h.data("chiron_activity_close", { activity_id: a, status: "abandoned", reason: "too big" })).toMatchObject({ closed: true, was: "open" });
    expect(JSON.stringify(await h.data("chiron_plan", { horizon: "today" }))).not.toContain(a);
  });
  it("requires failed_competencies on multi-competency failures (bug 2)", async () => {
    const a = await activity(["c", "d"]);
    const at = (await attempt(a)).attempt_id;
    const e = await h.error("chiron_assessment_record", { activity_id: a, attempt_ids: [at], assessment: failing() });
    expect(e).toMatchObject({ code: "RULE_VIOLATION", message: expect.stringMatching(/failed_competencies/) });
    expect((await h.data("chiron_assessment_record", { activity_id: a, attempt_ids: [at], assessment: failing({ failed_competencies: ["d"] }) })).warnings).toEqual([]);
    expect((await h.error("chiron_assessment_record", { activity_id: a, attempt_ids: [at], assessment: failing({ failed_competencies: ["zz"] }) })).code).toBe("INVALID_INPUT");
  });
  it("resolves misconceptions only within the activity's competencies (bug 9)", async () => {
    const a = await activity(["c"]);
    const at = (await attempt(a)).attempt_id;
    await h.data("chiron_assessment_record", { activity_id: a, attempt_ids: [at], assessment: failing({ misconceptions: [{ tag: "m1", description: "x" }] }) });
    const b = await activity(["d"]);
    const bt = (await attempt(b)).attempt_id;
    expect((await h.error("chiron_assessment_record", { activity_id: b, attempt_ids: [bt], assessment: assessment({ resolved_misconceptions: ["m1"] }) })).message).toMatch(/never recorded/);
    await h.data("chiron_assessment_record", { activity_id: b, attempt_ids: [bt], assessment: assessment({ resolved_misconceptions: ["c:m1"] }) });
  });
  it("resume puts a due review before an open activity (bug 4) and progress lists rediscoveries (bug 14)", async () => {
    for (const t of [0, 0.01, 0.02]) { h.at(t); await h.data("chiron_review_record", { competency: "c", outcome: "recalled" }); } // successive relearning: acquired
    h.at(10);
    await activity(["d"]);
    const r = await h.data("chiron_resume");
    expect(r.next).toMatchObject({ source: "due_review" });
    await h.data("chiron_rediscovery_record", { rediscovery: { title: "r", statement: "s", competencies: ["c"], reconstructed_at: "2026-03-12T09:00:00.000Z", literature_consulted_after_reconstruction: "no", novelty: "unchecked", novelty_rationale: "not checked" } });
    expect((await h.data("chiron_progress")).rediscoveries).toHaveLength(1);
  });
});

describe("read models", () => {
  it("serves calibration, scheduler and timeline views, and ndjson export", async () => {
    await h.data("chiron_review_record", { competency: "c", outcome: "recalled", confidence: 80 });
    expect((await h.data("chiron_progress", { view: "calibration" })).calibration).toMatchObject({ n: 1, brier: null });
    expect((await h.data("chiron_progress", { view: "scheduler" })).units[0]).toMatchObject({ unit: "c", status: "learning" });
    expect((await h.data("chiron_progress", { view: "timeline" })).events[0].kind).toBe("review");
    const ex = await h.data("chiron_export", { format: "ndjson" });
    expect(ex.content.split("\n").map((l: string) => JSON.parse(l).kind)).toEqual(["review"]);
    expect((await h.data("chiron_plan", { horizon: "week" })).days).toHaveLength(7);
  });
  it("lists no deprecated tools and no duplicates", () => {
    for (const n of ["chiron_review_queue", "chiron_export_summary"]) expect(TOOLS.find((t) => t.name === n), n).toBeUndefined();
    expect(TOOLS.every((t) => !/^Deprecated/.test(t.description))).toBe(true);
    expect(new Set(TOOLS.map((t) => t.name)).size).toBe(TOOLS.length);
  });
});
