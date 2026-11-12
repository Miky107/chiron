import * as fs from "node:fs/promises";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { harness } from "./helpers/harness.js";

const T = "2026-03-01T10:00:00.000Z";
/** Write a v1 record exactly as Chiron 0.1 wrote it. */
async function v1(dir: string, sub: string, id: string, body: string) {
  await fs.writeFile(path.join(dir, ".chiron", sub, `${id}.yaml`), body);
}

describe("reading projects written by Chiron 0.1", () => {
  it("reads v1 activities, attempts and reviews through adapters without rewriting them", async () => {
    const h = await harness();
    const pid = (await h.data("chiron_project_status")).project.id as string;
    await h.data("chiron_competency_upsert", { id: "c", name: "C" });
    await v1(h.dir, "activities", "chact_0000old01", `schema: chiron.activity/v1\nid: chact_0000old01\nproject_id: ${pid}\ntitle: old\nkind: other\nrole: practice\nscaffold: full_problem\ngoal: g\nsuccess_condition: s\ncompetencies: []\nsources: []\nrelations: {}\ncreated_at: ${T}\n`);
    await v1(h.dir, "activities", "chact_0000old02", `schema: chiron.activity/v1\nid: chact_0000old02\nproject_id: ${pid}\ntitle: old2\nkind: other\nrole: practice\nscaffold: full_problem\ngoal: g\nsuccess_condition: s\ncompetencies: [c]\nsources: []\nrelations: {}\ncreated_at: ${T}\n`);
    const attempt = `schema: chiron.attempt/v1\nid: chat_0000old03\nproject_id: ${pid}\nactivity_id: chact_0000old02\ntype: solution\nsummary: x\nfidelity: summary\nassistance:\n  level: hint\n  evidence: observed\n  hints: 2\nself_assessment:\n  confidence: high\nartifacts: []\nsubmitted_at: ${T}\ncreated_at: ${T}\nstatus: submitted\n`;
    await v1(h.dir, "attempts", "chat_0000old03", attempt);
    await v1(h.dir, "reviews", "chrv_0000old04", `schema: chiron.review/v1\nid: chrv_0000old04\nproject_id: ${pid}\ncompetency: c\nperformed_at: ${T}\noutcome: recalled\nassistance: none\nconfidence: medium\ntransfer_probe: false\nartifacts: []\ncreated_at: ${T}\n`);

    const status = await h.data("chiron_project_status");
    expect(status.problems ?? []).toEqual([]);
    const got = await h.data("chiron_attempt_get", { id: "chat_0000old03" });
    expect(got.attempt.schema).toBe("chiron.attempt/v2");
    expect(got.attempt.self_assessment).toEqual({ confidence_pct: 90 });
    expect(got.attempt.hint_max_rung).toBe(2);
    const old = await h.data("chiron_activity_get", { id: "chact_0000old01" });
    expect(old.activity.uncategorized).toBe(true);
    const prog = await h.data("chiron_progress");
    expect(JSON.stringify(prog)).not.toContain('"general"');
    // The file on disk is untouched.
    expect(await fs.readFile(path.join(h.dir, ".chiron/attempts/chat_0000old03.yaml"), "utf8")).toBe(attempt);
  });

  it("still rejects unknown schema versions", async () => {
    const h = await harness();
    const pid = (await h.data("chiron_project_status")).project.id as string;
    await v1(h.dir, "reviews", "chrv_0000old09", `schema: chiron.review/v9\nid: chrv_0000old09\nproject_id: ${pid}\n`);
    const s = await h.data("chiron_project_status");
    expect(JSON.stringify(s)).toContain("UNSUPPORTED_SCHEMA");
  });
});
