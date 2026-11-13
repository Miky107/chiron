import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { onPath } from "../src/storage/toolchain.js";
import { assessment, harness, type Harness } from "./helpers/harness.js";

let h: Harness;
/** A PATH holding fake executables (empty files with the execute bit); nothing is ever run. */
async function fakePath(...exes: string[]): Promise<string> {
  const bin = await fs.mkdtemp(path.join(os.tmpdir(), "chiron-bin-"));
  for (const e of exes) await fs.writeFile(path.join(bin, e), "", { mode: 0o755 });
  return bin;
}
const exists = (p: string) => fs.stat(p).then(() => true, () => false);

beforeEach(async () => {
  h = await harness();
  await h.data("chiron_competency_upsert", { id: "loops", name: "Loops" });
});

const pyFiles = [
  { path: "sum.py", content: "def total(xs):\n    pass\n", visibility: "learner" },
  { path: "test_sum.py", content: "from sum import total\n\ndef test_empty():\n    assert total([]) == 0\n", visibility: "learner" },
  { path: "test_hidden.py", content: "from sum import total\n\ndef test_neg():\n    assert total([-1, 1]) == 0\n", visibility: "hidden" },
  { path: "sum.py", content: "def total(xs):\n    return sum(xs)\n", visibility: "reference" },
];

describe("toolchain detection", () => {
  it("finds executables on PATH by stat only", async () => {
    const bin = await fakePath("python3");
    expect(await onPath("python3", { PATH: bin })).toBe(path.join(bin, "python3"));
    expect(await onPath("cargo", { PATH: bin })).toBeUndefined();
    await fs.writeFile(path.join(bin, "noexec"), "", { mode: 0o644 });
    expect(await onPath("noexec", { PATH: bin })).toBeUndefined();
  });

  it("a Python marker gives uv when present, else python3 -m pytest", async () => {
    h.rt.env = { PATH: await fakePath("uv", "python3") };
    const files = [{ path: "pyproject.toml", content: "[project]\nname='x'\n", visibility: "learner" }, ...pyFiles];
    const a = await h.data("chiron_lab_create", { competency: "loops", format: "write_to_tests", title: "Sum", files });
    expect(a).toMatchObject({ language: "python", test_command: "uv run pytest", toolchain: { name: "uv", detected_by: "marker:pyproject.toml" } });
    expect(a.hidden_test_command).toMatch(/^uv run python -m pytest \.\.\/\.\.\/\.\.\/\.chiron\/labs\/lab_[0-9a-z]+\/hidden$/);
    h.rt.env = { PATH: await fakePath("python3") };
    const b = await h.data("chiron_lab_create", { competency: "loops", format: "kata", files: [{ path: "requirements.txt", content: "pytest\n", visibility: "learner" }, pyFiles[0]] });
    expect(b).toMatchObject({ test_command: "python3 -m pytest", toolchain: { detected_by: "marker:requirements.txt" } });
    expect(b.dir).toMatch(/^labs\/loops\/02-/);
  });

  it("detects package.json test runners and ancestor markers", async () => {
    h.rt.env = { PATH: await fakePath("node") };
    await fs.writeFile(path.join(h.dir, "package.json"), JSON.stringify({ devDependencies: { vitest: "1" } }));
    const a = await h.data("chiron_lab_create", { competency: "loops", format: "modify", language: undefined, files: [{ path: "a.test.js", content: "x", visibility: "learner" }] });
    expect(a).toMatchObject({ language: "javascript", test_command: "npx vitest run", toolchain: { detected_by: "marker:package.json" } });
  });

  it("returns TOOLCHAIN_MISSING and writes nothing when no toolchain exists", async () => {
    h.rt.env = { PATH: await fakePath("node") };
    const e = await h.error("chiron_lab_create", { competency: "loops", format: "kata", language: "rust", dir: "labs/r", files: [{ path: "src/lib.rs", content: "", visibility: "learner" }] });
    expect(e.code).toBe("TOOLCHAIN_MISSING");
    expect((e as { hint?: string }).hint).toMatch(/rustup.*found on PATH: javascript/);
    expect(await exists(path.join(h.dir, "labs/r"))).toBe(false);
    h.rt.env = {};
    expect((await h.error("chiron_lab_create", { competency: "loops", format: "kata", files: [] })).code).toBe("TOOLCHAIN_MISSING");
    expect((await h.error("chiron_lab_create", { competency: "loops", format: "kata", language: "cobol", files: [] })).code).toBe("INVALID_INPUT");
  });
});

describe("labs", () => {
  beforeEach(async () => { h.rt.env = { PATH: await fakePath("python3") }; });

  it("keeps hidden tests and the reference solution in Chiron state only", async () => {
    const a = await h.data("chiron_lab_create", { competency: "loops", format: "write_to_tests", title: "Sum it", files: pyFiles });
    expect(a.dir).toBe("labs/loops/01-sum-it");
    expect(a.created_files).toContain("labs/loops/01-sum-it/sum.py");
    const learnerDir = path.join(h.dir, a.dir);
    expect((await fs.readdir(learnerDir)).sort()).toEqual(["sum.py", "test_sum.py"]);
    expect(await fs.readFile(path.join(learnerDir, "sum.py"), "utf8")).toContain("pass");
    const state = path.join(h.dir, ".chiron/labs", a.lab_id);
    expect(await fs.readFile(path.join(state, "reference/sum.py"), "utf8")).toContain("return sum");
    expect(await exists(path.join(state, "hidden/test_hidden.py"))).toBe(true);
    const got = (await h.data("chiron_lab_get", { lab_id: a.lab_id })).lab;
    expect(got).toMatchObject({ format: "write_to_tests", learner_files: ["sum.py", "test_sum.py"], hidden_files: ["test_hidden.py"], reference_files: ["sum.py"] });
    expect(JSON.stringify(got)).not.toContain("return sum");
  });

  it("checks a lab without visible tests through the hidden ones, and never leaves a copy behind", async () => {
    const files = [
      { path: "src/lib.rs", content: "pub fn total(xs: &[i32]) -> i32 { 0 }\n", visibility: "learner" },
      { path: "hidden/tests/hidden.rs", content: "#[test] fn neg() {}\n", visibility: "hidden" },
      { path: "reference/src/lib.rs", content: "pub fn total(xs: &[i32]) -> i32 { xs.iter().sum() }\n", visibility: "reference" },
    ];
    const bin = await fakePath();
    // A fake cargo that lists what it would test: proves the hidden tests sit next to the learner's code.
    await fs.writeFile(path.join(bin, "cargo"), "#!/bin/sh\nls src tests\n", { mode: 0o755 });
    h.rt.env = { PATH: bin };
    const a = await h.data("chiron_lab_create", { competency: "loops", format: "kata", language: "rust", files });
    expect(a.learner_can_run_tests).toBe(false);
    expect(a.warnings.join(" ")).toMatch(/no tests, so test_command checks nothing/);
    expect(a.learner_brief).toBe(`Your files are in ${a.dir}/ (src/lib.rs). Tell me when you want your work checked.`);
    expect(JSON.stringify(a.learner_brief)).not.toMatch(/hidden|chiron/);
    const got = (await h.data("chiron_lab_get", { lab_id: a.lab_id })).lab;
    expect(got).toMatchObject({ hidden_files: ["tests/hidden.rs"], reference_files: ["src/lib.rs"] });
    const { execFileSync } = await import("node:child_process");
    const out = execFileSync("/bin/sh", ["-c", a.hidden_test_command], { cwd: path.join(h.dir, a.dir), env: { PATH: `${bin}:/usr/bin:/bin` }, encoding: "utf8" });
    expect(out.split("\n")).toEqual(expect.arrayContaining(["lib.rs", "hidden.rs"]));
    expect(await fs.readdir(path.join(h.dir, ".chiron/cache/checks"))).toEqual([]);
    expect((await fs.readdir(path.join(h.dir, a.dir))).sort()).toEqual(["src"]);
  });

  it("refuses learner text that points at the answer key", async () => {
    const readme = { path: "README.md", content: "Extra checks live in .chiron/labs/x/hidden/test_x.py", visibility: "learner" };
    expect((await h.error("chiron_lab_create", { competency: "loops", format: "kata", files: [pyFiles[0], readme] })).code).toBe("INVALID_INPUT");
    const ok = { path: "README.md", content: "Make total() pass. I will run extra checks you cannot see.", visibility: "learner" };
    const a = await h.data("chiron_lab_create", { competency: "loops", format: "kata", files: [pyFiles[0], pyFiles[1], ok] });
    expect(a.learner_can_run_tests).toBe(true);
    expect(a.learner_brief).toMatch(/Run `python3 -m pytest` there/);
  });

  it("never overwrites, rejects escaping paths, and is all-or-nothing", async () => {
    await fs.mkdir(path.join(h.dir, "labs/x"), { recursive: true });
    await fs.writeFile(path.join(h.dir, "labs/x/b.py"), "mine");
    const files = [{ path: "a.py", content: "1", visibility: "learner" }, { path: "b.py", content: "2", visibility: "learner" }];
    expect((await h.error("chiron_lab_create", { competency: "loops", format: "kata", dir: "labs/x", files })).code).toBe("FILE_EXISTS");
    expect(await exists(path.join(h.dir, "labs/x/a.py"))).toBe(false);
    expect(await fs.readFile(path.join(h.dir, "labs/x/b.py"), "utf8")).toBe("mine");
    expect((await h.error("chiron_lab_create", { competency: "loops", format: "kata", files: [{ path: "../evil.py", content: "", visibility: "learner" }] })).code).toBe("PATH_ESCAPE");
    expect((await h.error("chiron_lab_create", { competency: "loops", format: "kata", dir: ".chiron/x", files })).code).toBe("INVALID_INPUT");
  });

  it("PRIMM creates five linked activities; formats warn about what they lack", async () => {
    const a = await h.data("chiron_lab_create", { competency: "loops", format: "primm", files: [pyFiles[0]] });
    expect(a.activities).toHaveLength(5);
    const acts = await Promise.all(a.activities.map((id: string) => h.data("chiron_activity_get", { id })));
    expect(acts.map((x) => x.activity.title.split(":")[0])).toEqual(["Predict", "Run", "Investigate", "Modify", "Make"]);
    expect(acts[1].activity.relations.follows).toBe(a.activities[0]);
    expect(acts[4].activity.scaffold).toBe("full_problem");
    expect(a.warnings.join(" ")).toMatch(/no test files/);
    const d = await h.data("chiron_lab_create", { competency: "loops", format: "debug", files: [pyFiles[0]] });
    expect(d.warnings.join(" ")).toMatch(/no reference file/);
  });

  it("an item with a tests check hands the agent the lab's commands", async () => {
    const lab = await h.data("chiron_lab_create", { competency: "loops", format: "kata", files: pyFiles });
    const it1 = await h.data("chiron_item_upsert", { item: { competency: "loops", kind: "kata", prompt: "sum", author: "agent", check: { mode: "tests", lab_id: lab.lab_id } } });
    const r = await h.data("chiron_item_check", { item_id: it1.item_id });
    expect(r.agent_only).toMatchObject({ lab_id: lab.lab_id, run_from: lab.dir, test_command: "python3 -m pytest" });
    expect(r.agent_only.hidden_test_command).toContain("/hidden");
  });
});

describe("evidence", () => {
  const pdf = (pages: number) => `%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Count ${pages} >> endobj\n` +
    Array.from({ length: pages }, (_, i) => `${i + 3} 0 obj << /Type /Page /Parent 2 0 R >> endobj\n`).join("") + "%%EOF\n";

  it("counts PDF pages, links to the attempt and warns without a transcription", async () => {
    await fs.writeFile(path.join(h.dir, "work.pdf"), pdf(3));
    const act = (await h.data("chiron_activity_create", { title: "t", kind: "math", goal: "g", success_condition: "s", competencies: ["loops"] })).activity.id;
    const at = await h.data("chiron_attempt_record", { activity_id: act, type: "derivation", summary: "s", fidelity: "files_only", assistance_level: "none", assistance_evidence: "observed" });
    const e = await h.data("chiron_evidence_add", { path: "work.pdf", attempt_id: at.attempt.id });
    expect(e).toMatchObject({ kind: "pdf", pages: 3, activity_id: act });
    expect(e.warnings.join(" ")).toMatch(/no transcription/);
    const e2 = await h.data("chiron_evidence_add", { path: "work.pdf", attempt_id: at.attempt.id, transcription_text: "x = 2", transcription_fidelity: "partial", unreadable_regions: ["page 2, line 3"] });
    expect(e2.warnings).toEqual([`same file as evidence ${e.evidence_id}: this record adds the new link or transcription`]);
    expect(e2.transcription).toMatchObject({ text: "x = 2", fidelity: "partial" });
    const got = await h.data("chiron_activity_get", { id: act });
    expect(got.evidence.map((x: { id: string }) => x.id).sort()).toEqual([e.evidence_id, e2.evidence_id].sort());
    expect(got.evidence.find((x: { id: string }) => x.id === e2.evidence_id).transcription.text).toBe("x = 2");
    const back = await h.data("chiron_resume", {});
    expect(back.evidence).toHaveLength(2);
    expect(back.evidence.find((x: { id: string }) => x.id === e2.evidence_id)).toMatchObject({ kind: "pdf", path: "work.pdf", transcription: { fidelity: "partial", excerpt: "x = 2" } });
    expect(back.files.map((f: { path: string }) => f.path)).toContain("work.pdf");
    const r = await h.data("chiron_assessment_record", { activity_id: act, attempt_ids: [at.attempt.id], assessment: assessment({ level_demonstrated: "guided_application" }) });
    expect(r.warnings.join(" ")).toMatch(/unreadable regions/);
  });

  it("rejects a fake PDF unless accepted, and an inconsistent transcription", async () => {
    await fs.writeFile(path.join(h.dir, "fake.pdf"), "hello");
    expect((await h.error("chiron_evidence_add", { path: "fake.pdf" })).code).toBe("INVALID_PDF");
    const ok = await h.data("chiron_evidence_add", { path: "fake.pdf", accept_unverified: true });
    expect(ok.warnings.join(" ")).toMatch(/not a valid PDF/);
    await fs.writeFile(path.join(h.dir, "n.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    expect((await h.error("chiron_evidence_add", { path: "n.png", transcription_text: "x", transcription_fidelity: "verbatim", unreadable_regions: ["top"] })).code).toBe("INVALID_INPUT");
    expect((await h.error("chiron_evidence_add", { path: "n.png", transcription_text: "x" })).code).toBe("INVALID_INPUT");
    expect((await h.data("chiron_evidence_add", { path: "n.png" })).kind).toBe("image");
  });
});

describe("proof ladder", () => {
  const steps = [
    { claim: "Suppose sqrt 2 = p/q in lowest terms", justification: "assumption for contradiction" },
    { claim: "Then p^2 = 2q^2, so p is even", justification: "squaring; an odd square is odd" },
    { claim: "Write p = 2k, so q^2 = 2k^2 and q is even", justification: "substitute and divide by 2" },
    { claim: "p and q share the factor 2, a contradiction", justification: "lowest terms" },
  ];
  it("creates linked stages and items that hide the proof", async () => {
    const r = await h.data("chiron_proof_ladder", { competency: "loops", title: "Irrationality of sqrt 2", statement: "sqrt 2 is irrational", steps, key_idea: "parity forces a common factor" });
    expect(r.activities).toHaveLength(3);
    expect(r.warnings.join(" ")).toMatch(/no flawed variant/);
    const acts = await Promise.all(r.activities.map((id: string) => h.data("chiron_activity_get", { id })));
    expect(acts.map((a) => a.activity.scaffold)).toEqual(["worked_example", "completion", "full_problem"]);
    expect(acts[2].activity.relations.follows).toBe(r.activities[1]);
    const check = await h.data("chiron_item_check", { item_id: r.items.proof_reconstruction });
    expect(check.agent_only.key_ideas).toContain("step 2: Then p^2 = 2q^2, so p is even");
    const set = await h.data("chiron_practice_set", { competencies: ["loops"], size: 6 });
    const prompt = JSON.stringify(set);
    expect(prompt).not.toContain("so p is even");
    expect(prompt).not.toContain("lowest terms]");
  });
  it("adds a validation stage with a flawed variant and checks indexes", async () => {
    const flawed = { steps: [steps[0], { claim: "Then p^2 = 2q^2, so q is even", justification: "squaring" }], flaw_step: 1, flaw_reason: "evenness of p^2 says nothing about q yet" };
    const r = await h.data("chiron_proof_ladder", { competency: "loops", title: "sqrt 2", statement: "s", steps, key_idea: "k", flawed });
    expect(r.activities).toHaveLength(4);
    expect(r.items.proof_validation).toBeDefined();
    expect((await h.error("chiron_proof_ladder", { competency: "loops", title: "t", statement: "s", steps, key_idea: "k", blank_steps: [9] })).code).toBe("INVALID_INPUT");
  });
});
