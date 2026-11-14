import * as fs from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { followUps, repeatOf, SELF_REPORT_FOLLOW_UPS, SELF_REPORT_REPEAT_MINUTES } from "../src/tools/tools-self-report.js";
import { invoke } from "../src/tools/registry.js";
import { harness } from "./helpers/harness.js";

// A learner's own account of a session, with no plan or activity before it, is kept as low-confidence evidence.
describe("chiron_self_report", () => {
  it("records the account as a user-reported attempt with unknown assistance, without a prior plan", async () => {
    const h = await harness();
    await h.data("chiron_project_init", { name: "P", objective: "o" });
    await h.data("chiron_competency_upsert", { id: "limits", name: "Limits" });
    const r = await h.data("chiron_self_report", { report: "I read chapter 3 on limits and did six exercises", topic: "limits", competencies: ["limits"], minutes: 45 });
    expect(r).toMatchObject({ recorded: true, confidence: "low", why: expect.stringMatching(/supports no level/) });
    expect(r.follow_ups.length).toBeLessThanOrEqual(SELF_REPORT_FOLLOW_UPS);
    expect(r.follow_ups.map((f: { ask: string }) => f.ask)).toEqual([expect.stringMatching(/^Without notes, what is one thing from limits/), expect.stringMatching(/How sure/)]);
    expect(r.warnings).toBeUndefined();
    const { attempt: att } = await h.data("chiron_attempt_get", { id: r.attempt_id });
    expect(att).toMatchObject({ activity_id: r.activity_id, summary: "I read chapter 3 on limits and did six exercises", assistance: { level: "unknown", evidence: "unknown" } });
    expect(Date.parse(att.submitted_at) - Date.parse(att.started_at)).toBe(45 * 60_000);
    const act = await h.data("chiron_activity_get", { id: r.activity_id });
    expect(JSON.stringify(act)).toContain("Self-report: limits");
  });

  it("keeps a report with no competency as uncategorized and asks which skill only when there is room", async () => {
    const h = await harness();
    await h.data("chiron_project_init", { name: "P", objective: "o" });
    const r = await h.data("chiron_self_report", { report: "watched a lecture", topic: "eigenvalues", self_confidence: 40 });
    expect(r.follow_ups.map((f: { ask: string }) => f.ask)).toEqual([expect.stringMatching(/eigenvalues/), "Which skill in this study was it for?"]);
    const prog = await h.data("chiron_progress", {});
    expect(JSON.stringify(prog)).not.toMatch(/mastery_claim_supported":true/);
  });

  it("never becomes open work the planner offers: the session it reports is over", async () => {
    const h = await harness();
    await h.data("chiron_project_init", { name: "P", objective: "o" });
    const r = await h.data("chiron_self_report", { report: "watched a lecture", topic: "eigenvalues" });
    const res = await h.data("chiron_resume", {});
    const plan = await h.data("chiron_plan", { horizon: "today" });
    expect(JSON.stringify([res.next, res.alternatives, res.stale_activities, plan.blocks, plan.deferred])).not.toContain(r.activity_id);
    await h.data("chiron_attempt_record", { activity_id: r.activity_id, type: "retrieval", summary: "eigenvalues scale eigenvectors", fidelity: "summary", assistance_level: "none", assistance_evidence: "user_reported" });
  });

  it("the same report again within the window returns the first record (duplicate: true) and saves nothing", async () => {
    const h = await harness();
    await h.data("chiron_project_init", { name: "P", objective: "o" });
    const report = { report: "I read chapter 3 on limits", topic: "limits" };
    const first = await h.data("chiron_self_report", report);
    const count = async () => (await fs.readdir(h.dir, { recursive: true })).filter((f) => f.endsWith(".yaml")).length;
    const before = await count();
    h.at(10 / (24 * 60)); // ten minutes later, a retried call with the same words (spacing aside)
    const again = await h.data("chiron_self_report", { ...report, report: "  I read chapter 3   on limits " });
    expect(again).toMatchObject({ recorded: true, duplicate: true, activity_id: first.activity_id, attempt_id: first.attempt_id, confidence: "low" });
    expect(await count()).toBe(before);
    const other = await h.data("chiron_self_report", { ...report, report: "I read chapter 4 on limits" });
    expect(other.duplicate).toBeUndefined();
    h.at((SELF_REPORT_REPEAT_MINUTES + 11) / (24 * 60)); // past the window: a new session's report of the same words
    const later = await h.data("chiron_self_report", report);
    expect(later.duplicate).toBeUndefined();
    expect(later.attempt_id).not.toBe(first.attempt_id);
  });

  it("two identical reports sent at once (parallel tool calls) record once", async () => {
    const h = await harness();
    const report = { report: "I read chapter 3 on limits", topic: "limits" };
    const [x, y] = await Promise.all([h.data("chiron_self_report", report), h.data("chiron_self_report", report)]);
    expect(y.attempt_id).toBe(x.attempt_id);
    expect([x.duplicate, y.duplicate].filter(Boolean)).toEqual([true]);
    expect((await fs.readdir(h.dir, { recursive: true })).some((f) => f.endsWith("self-report.lock"))).toBe(false);
  });

  it("a repeat matches only a live self-report attempt within the window before now", () => {
    const now = new Date("2026-03-02T10:30:00.000Z");
    const acts = [{ id: "act_s", title: "Self-report: x" }, { id: "act_p", title: "Practice x" }];
    const at = (id: string, activity_id: string, submitted_at: string) => ({ id, activity_id, summary: "did x", submitted_at });
    expect(repeatOf("did x", now, [at("a1", "act_p", "2026-03-02T10:20:00.000Z")], acts)).toBeUndefined();
    expect(repeatOf("did x", now, [at("a1", "act_s", "2026-03-02T09:59:00.000Z")], acts)).toBeUndefined();
    expect(repeatOf("did x", now, [at("a1", "act_s", "2026-03-02T10:31:00.000Z")], acts)).toBeUndefined();
    expect(repeatOf("did x", now, [at("a1", "act_s", "2026-03-02T10:01:00.000Z"), at("a2", "act_s", "2026-03-02T10:20:00.000Z")], acts)?.id).toBe("a2");
  });

  it("follow-ups never exceed the cap and the retrieval check comes first", () => {
    for (const confidence of [true, false]) for (const competencies of [true, false]) {
      const f = followUps({ topic: "t", confidence, competencies });
      expect(f.length).toBeGreaterThanOrEqual(1);
      expect(f.length).toBeLessThanOrEqual(2);
      expect(f[0]!.ask).toMatch(/^Without notes/);
    }
  });

  it("with no study, answers no_study and says the report was not saved", async () => {
    const h = await harness();
    const r: any = await invoke(h.rt, "chiron_self_report", { report: "did stuff", topic: "x" }, { discover: false });
    expect(r.data).toMatchObject({ status: "no_study", saved: false, next_call: { tool: "chiron_project_init" } });
  });
});
