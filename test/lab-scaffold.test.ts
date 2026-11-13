import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { harness, type Harness } from "./helpers/harness.js";

let h: Harness;
async function fakePath(...exes: string[]): Promise<string> {
  const bin = await fs.mkdtemp(path.join(os.tmpdir(), "chiron-bin-"));
  for (const e of exes) await fs.writeFile(path.join(bin, e), "", { mode: 0o755 });
  return bin;
}
const read = (rel: string) => fs.readFile(path.join(h.dir, rel), "utf8");
const exists = (rel: string) => fs.stat(path.join(h.dir, rel)).then(() => true, () => false);
const lab = (over: Record<string, unknown>) => h.data("chiron_lab_create", { competency: "loops", format: "kata", ...over });

beforeEach(async () => {
  h = await harness();
  await h.data("chiron_competency_upsert", { id: "loops", name: "Loops" });
});

describe("lab scaffolds (U8)", () => {
  it("writes the Cargo.toml of `cargo new --lib` with a valid crate name, and src/lib.rs only when missing", async () => {
    h.rt.env = { PATH: await fakePath("cargo") };
    const a = await lab({ language: "rust", title: "Own it", files: [{ path: "tests/own.rs", content: "#[test]\nfn t() {}\n", visibility: "learner" }] });
    expect(a.dir).toBe("labs/loops/01-own-it");
    expect(a.scaffold).toEqual({ command: "cargo new --lib --name lab_01_own_it", files: ["Cargo.toml", "src/lib.rs"] });
    expect(await read(`${a.dir}/Cargo.toml`)).toMatch(/^\[package\]\nname = "lab_01_own_it"\nversion = "0\.1\.0"\nedition = "2021"\n/);
    expect(await exists(`${a.dir}/src/lib.rs`)).toBe(true);
    expect(a.created_files).toEqual(expect.arrayContaining([`${a.dir}/Cargo.toml`, `${a.dir}/src/lib.rs`, `${a.dir}/tests/own.rs`]));
    expect(a.warnings.join(" ")).not.toMatch(/no Cargo\.toml/);
    const b = await lab({ language: "rust", dir: "labs/b", files: [{ path: "src/lib.rs", content: "pub fn f() {}\n", visibility: "learner" }] });
    expect(b.scaffold.files).toEqual(["Cargo.toml"]);
    expect(await read("labs/b/src/lib.rs")).toBe("pub fn f() {}\n");
    const c = await lab({ language: "rust", dir: "labs/c", files: [{ path: "Cargo.toml", content: "[package]\nname = \"mine\"\n", visibility: "learner" }, { path: "src/lib.rs", content: "", visibility: "learner" }] });
    expect(c.scaffold).toBeUndefined();
  });

  it("gives Python labs pythonpath [\".\"] and python -m pytest for visible and hidden runs", async () => {
    h.rt.env = { PATH: await fakePath("uv", "python3") };
    const files = [
      { path: "sum.py", content: "def total(xs):\n    pass\n", visibility: "learner" },
      { path: "tests/test_sum.py", content: "from sum import total\n", visibility: "learner" },
      { path: "test_hidden.py", content: "from sum import total\n", visibility: "hidden" },
    ];
    const a = await lab({ files });
    expect(a.test_command).toBe("uv run --no-project --with pytest python -m pytest");
    expect(a.hidden_test_command).toMatch(/^uv run --no-project --with pytest python -m pytest \S+\/hidden$/);
    expect(a.scaffold).toEqual({ files: ["pyproject.toml"] });
    expect(await read(`${a.dir}/pyproject.toml`)).toMatch(/\[tool\.pytest\.ini_options\]\npythonpath = \["\."\]\n/);
    h.rt.env = { PATH: await fakePath("python3") };
    const b = await lab({ dir: "labs/py", files });
    expect(b.test_command).toBe("python3 -m pytest");
    expect(b.hidden_test_command).toMatch(/^python3 -m pytest /);
  });

  it("puts a runner prefix from the call, or from the project settings, in front of every command", async () => {
    h.rt.env = { PATH: await fakePath() };
    const a = await lab({ language: "rust", dir: "labs/r", runner_prefix: "nix shell nixpkgs#cargo -c", files: [{ path: "src/lib.rs", content: "", visibility: "learner" }, { path: "t.rs", content: "", visibility: "hidden" }] });
    expect(a.not_run).toBeUndefined();
    expect(a.test_command).toBe("nix shell nixpkgs#cargo -c cargo test");
    expect(a.hidden_test_command).toContain("(cd \"$d\" && nix shell nixpkgs#cargo -c cargo test)");
    expect(a.warnings.join(" ")).toMatch(/cargo is not on PATH: the commands run through the runner prefix/);
    const marker = path.join(h.dir, ".chiron", "project.yaml");
    await fs.appendFile(marker, "settings:\n  runner_prefix: nix shell nixpkgs#cmake nixpkgs#gcc -c\n");
    const b = await lab({ language: "cpp", dir: "labs/c", files: [{ path: "CMakeLists.txt", content: "", visibility: "learner" }] });
    expect(b.test_command).toBe("nix shell nixpkgs#cmake nixpkgs#gcc -c sh -c 'cmake -S . -B build && cmake --build build && ctest --test-dir build'");
    expect((await h.error("chiron_lab_create", { competency: "loops", format: "kata", dir: "labs/x", runner_prefix: "a\nb", files: [] })).code).toBe("INVALID_INPUT");
  });

  it("on a missing toolchain writes the scaffold and records the tests as not_run instead of failing", async () => {
    h.rt.env = { PATH: await fakePath("node") };
    const a = await lab({ language: "rust", dir: "labs/r", files: [{ path: "src/lib.rs", content: "", visibility: "learner" }] });
    expect(await exists("labs/r/Cargo.toml")).toBe(true);
    expect(a.not_run).toMatchObject({ reason: expect.stringMatching(/cargo/), install: expect.stringMatching(/rustup/), available: ["javascript", "typescript"] });
    expect(a.check).toMatchObject({ kind: "test_run", status: "not_run", executed_by: "nobody", command: "cargo test", reason_not_run: expect.stringMatching(/cargo/) });
    expect(a.learner_brief).toMatch(/cannot be run on this machine yet/);
    expect((await h.data("chiron_lab_get", { lab_id: a.lab_id })).lab.not_run.reason).toMatch(/cargo/);
  });
});
