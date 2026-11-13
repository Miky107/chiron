import { execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { fixedClock } from "../src/core/clock.js";
import { invoke } from "../src/tools/registry.js";
import type { Runtime } from "../src/storage/project.js";

/**
 * Two working copies of one project, each recording offline, then rebasing onto the other through a bare remote.
 * Git runs with a throwaway config so the test never depends on (or touches) the machine's git settings.
 */
let root: string, env: NodeJS.ProcessEnv;
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const NOW = "2026-03-02T10:00:00.000Z";

async function writer(dir: string) {
  const rt: Runtime = { clock: fixedClock(NOW), env: {}, cwd: os.tmpdir(), configDir: await fs.mkdtemp(path.join(os.tmpdir(), "chiron-cfg-")), platform: "darwin" };
  const project_root = path.join(dir, "course");
  return {
    project_root,
    at: (iso: string) => { rt.clock = fixedClock(iso); },
    data: async (name: string, args: Record<string, unknown> = {}) => {
      const r = (await invoke(rt, name, { project_root, ...args }, { discover: false })) as { ok: boolean; data?: any; error?: any };
      if (!r.ok) throw new Error(`${name}: ${r.error.code} ${r.error.message}`);
      return r.data;
    },
  };
}
const attempt = (activity_id: string, summary: string) => ({ activity_id, type: "solution", summary, fidelity: "summary", assistance_level: "none", assistance_evidence: "observed" });
async function files(dir: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (rel: string) => {
    for (const e of await fs.readdir(path.join(dir, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { if (e.name !== "cache") await walk(r); } else out.push(r);
    }
  };
  await walk("");
  return out.sort();
}
const auditLines = async (project: string) => {
  const dir = path.join(project, ".chiron", "audit");
  const all = await Promise.all((await fs.readdir(dir)).map((n) => fs.readFile(path.join(dir, n), "utf8")));
  return all.join("").split("\n").filter(Boolean);
};
const ACT = { title: "t", kind: "other", goal: "g", success_condition: "s", competencies: ["c"] };
const commitAll = (cwd: string, msg: string) => { git(cwd, "add", "-A"); git(cwd, "commit", "-q", "-m", msg); };

beforeAll(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "chiron-sync-"));
  const cfg = path.join(root, "gitconfig");
  await fs.writeFile(cfg, "[user]\n\tname = Test\n\temail = test@example.invalid\n[commit]\n\tgpgsign = false\n[init]\n\tdefaultBranch = main\n");
  env = { PATH: process.env["PATH"], HOME: root, GIT_CONFIG_GLOBAL: cfg, GIT_CONFIG_NOSYSTEM: "1" };
});

describe("two working copies of one project", () => {
  it("keep every record, both audit lines and the same progress after rebasing onto each other", async () => {
    git(root, "init", "-q", "--bare", "remote.git");
    git(root, "clone", "-q", "remote.git", "a");
    const a = await writer(path.join(root, "a"));
    await fs.mkdir(a.project_root);
    await a.data("chiron_project_init", { name: "P", objective: "o" });
    await a.data("chiron_competency_upsert", { id: "c", name: "C" });
    const act = (await a.data("chiron_activity_create", ACT)).activity.id as string;
    const shared = (await a.data("chiron_attempt_record", attempt(act, "shared"))).attempt.id as string;
    commitAll(path.join(root, "a"), "start");
    git(path.join(root, "a"), "push", "-q", "origin", "main");
    git(root, "clone", "-q", "remote.git", "b");
    const b = await writer(path.join(root, "b"));

    a.at("2026-03-02T11:00:00.000Z");
    b.at("2026-03-02T11:00:00.000Z");
    const fromA = (await a.data("chiron_attempt_record", attempt(act, "on a"))).attempt.id as string;
    const fromB = (await b.data("chiron_attempt_record", attempt(act, "on b"))).attempt.id as string;
    await a.data("chiron_attempt_supersede", { attempt_id: shared, reason: "duplicate" });
    await b.data("chiron_attempt_supersede", { attempt_id: shared, reason: "wrong_files" });
    await b.data("chiron_review_record", { competency: "c", outcome: "recalled", assistance: "none" });
    const before = { a: await auditLines(a.project_root), b: await auditLines(b.project_root) };
    commitAll(path.join(root, "a"), "a");
    commitAll(path.join(root, "b"), "b");

    git(path.join(root, "a"), "push", "-q", "origin", "main");
    git(path.join(root, "b"), "pull", "-q", "--rebase", "origin", "main");
    git(path.join(root, "b"), "push", "-q", "origin", "main");
    git(path.join(root, "a"), "pull", "-q", "--rebase", "origin", "main");

    expect(await files(a.project_root)).toEqual(await files(b.project_root));
    const attempts = (await files(a.project_root)).filter((f) => f.startsWith(".chiron/attempts/"));
    for (const id of [shared, fromA, fromB]) expect(attempts).toContain(`.chiron/attempts/${id}.yaml`);
    expect(attempts.filter((f) => f.includes(".supersede."))).toHaveLength(2);
    const merged = await auditLines(a.project_root);
    expect(merged).toEqual(await auditLines(b.project_root));
    expect(new Set(merged)).toEqual(new Set([...before.a, ...before.b]));
    for (const line of merged) expect(() => JSON.parse(line)).not.toThrow();
    a.at("2026-03-03T09:00:00.000Z");
    b.at("2026-03-03T09:00:00.000Z");
    const progress = await a.data("chiron_progress");
    expect(progress).toEqual(await b.data("chiron_progress"));
    expect(progress.competencies[0].competency).toBe("c");
  });

  it("starts a new line when an audit log was left without a trailing newline", async () => {
    const w = await writer(path.join(root, "solo"));
    await fs.mkdir(w.project_root, { recursive: true });
    await w.data("chiron_project_init", { name: "P", objective: "o" });
    await w.data("chiron_competency_upsert", { id: "c", name: "C" });
    await w.data("chiron_activity_create", ACT);
    const dir = path.join(w.project_root, ".chiron", "audit");
    const [log] = await fs.readdir(dir);
    const file = path.join(dir, log!);
    await fs.writeFile(file, (await fs.readFile(file, "utf8")).trimEnd());
    await w.data("chiron_activity_create", ACT);
    const lines = (await fs.readFile(file, "utf8")).split("\n");
    expect(lines.at(-1)).toBe("");
    for (const line of lines.filter(Boolean)) expect(() => JSON.parse(line)).not.toThrow();
  });
});
