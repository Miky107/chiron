import * as fs from "node:fs/promises";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { loadState } from "../src/storage/load.js";
import { loadProject } from "../src/storage/project.js";
import type { Ctx } from "../src/storage/records.js";
import { stringifyYaml } from "../src/storage/yaml.js";
import { harness, type Harness } from "./helpers/harness.js";

/** Two writers annotating the same record must never produce the same file name, and replay must pick one winner. */
async function setup() {
  const h = await harness();
  await h.data("chiron_competency_upsert", { id: "c", name: "C" });
  const act = (await h.data("chiron_activity_create", { title: "t", kind: "other", goal: "g", success_condition: "s", competencies: ["c"] })).activity.id as string;
  const att = (await h.data("chiron_attempt_record", { activity_id: act, type: "solution", summary: "x", fidelity: "summary", assistance_level: "none", assistance_evidence: "observed" })).attempt.id as string;
  const ctx: Ctx = { rt: h.rt, project: await loadProject(h.dir) };
  return { h, act, att, ctx };
}
const names = async (h: Harness, dir: string) => (await fs.readdir(path.join(h.dir, ".chiron", dir))).sort();
/** Write a copy of an annotation as another writer would: a new id, a new time, other fields, under `name`. */
async function copyAs(h: Harness, dir: string, from: string, name: string, over: Record<string, unknown>) {
  const rec = parse(await fs.readFile(path.join(h.dir, ".chiron", dir, from), "utf8")) as Record<string, unknown>;
  await fs.writeFile(path.join(h.dir, ".chiron", dir, name.replace("{id}", String(over["id"]))), stringifyYaml({ ...rec, ...over }));
}

describe("annotations from several writers", () => {
  it("writes an annotation under its own id, next to the record it annotates", async () => {
    const { h, att } = await setup();
    h.at(0.1);
    const sp = (await h.data("chiron_attempt_supersede", { attempt_id: att, reason: "duplicate" })).record.id as string;
    expect(await names(h, "attempts")).toEqual([`${att}.yaml`, `${att}.supersede.${sp}.yaml`].sort());
  });

  it("reads legacy and per-writer names together; for a supersede the latest wins, ties broken by id", async () => {
    const { h, att, ctx } = await setup();
    h.at(0.1);
    const first = (await h.data("chiron_attempt_supersede", { attempt_id: att, reason: "duplicate" })).record;
    const file = `${att}.supersede.${first.id}.yaml`;
    await copyAs(h, "attempts", file, `${att}.supersede.yaml`, { id: "chsp_000legacy0", created_at: "2026-03-01T09:00:00.000Z", reason: "wrong_files" });
    await copyAs(h, "attempts", file, `${att}.supersede.{id}.yaml`, { id: "chsp_zzzlater00", created_at: "2026-03-03T09:00:00.000Z", reason: "entered_in_error" });
    await copyAs(h, "attempts", file, `${att}.supersede.{id}.yaml`, { id: "chsp_aaalater00", created_at: "2026-03-03T09:00:00.000Z", reason: "wrong_assistance_label" });
    const st = await loadState(ctx);
    expect(st.problems).toEqual([]);
    expect(st.attempt_supersedes.map((s) => s.id)).toEqual(["chsp_zzzlater00"]);
    expect(st.attempt_supersedes[0]!.reason).toBe("entered_in_error");
    expect(st.supersededAttempts.has(att)).toBe(true);
    expect(st.attempts.some((a) => a.id === att)).toBe(false);
  });

  it("for a close or an end the earliest wins, ties broken by id", async () => {
    const { h, act, ctx } = await setup();
    const ses = (await h.data("chiron_session_start", {})).session.id as string;
    h.at(0.1);
    const close = (await h.data("chiron_activity_close", { activity_id: act, status: "completed", reason: "done" })).close;
    const end = await h.data("chiron_session_end", { session_id: ses });
    const endFile = (await names(h, "sessions")).find((n) => n.startsWith(`${ses}.end.`))!;
    const endId = endFile.split(".")[2]!;
    expect(endFile).toBe(`${ses}.end.${endId}.yaml`);
    expect(end).toBeTruthy();
    const closeFile = `${act}.close.${close.id}.yaml`;
    await copyAs(h, "activities", closeFile, `${act}.close.{id}.yaml`, { id: "chcl_zzzearly00", closed_at: "2026-03-02T10:30:00.000Z", status: "abandoned" });
    await copyAs(h, "activities", closeFile, `${act}.close.{id}.yaml`, { id: "chcl_aaaearly00", closed_at: "2026-03-02T10:30:00.000Z", status: "superseded" });
    await copyAs(h, "sessions", endFile, `${ses}.end.{id}.yaml`, { id: "ses_0000early00", ended_at: "2026-03-02T10:20:00.000Z", minutes: 20, end_reason: "budget" });
    const st = await loadState(ctx);
    expect(st.problems).toEqual([]);
    expect(st.activity_closes.map((c) => [c.id, c.status])).toEqual([["chcl_aaaearly00", "superseded"]]);
    expect(st.session_ends.map((e) => [e.id, e.end_reason])).toEqual([["ses_0000early00", "budget"]]);
    expect((await h.data("chiron_activity_close", { activity_id: act, status: "completed", reason: "again" })).already).toBe(true);
  });

  it("flags a per-writer file whose name does not match its record id", async () => {
    const { h, att, ctx } = await setup();
    h.at(0.1);
    const first = (await h.data("chiron_attempt_supersede", { attempt_id: att, reason: "duplicate" })).record;
    await copyAs(h, "attempts", `${att}.supersede.${first.id}.yaml`, `${att}.supersede.chsp_0000other0.yaml`, { id: "chsp_0000wrong0" });
    const st = await loadState(ctx);
    expect(st.problems.map((p) => p.code)).toEqual(["CORRUPT_RECORD"]);
    expect(st.attempt_supersedes.map((s) => s.id)).toEqual([first.id]);
  });
});
