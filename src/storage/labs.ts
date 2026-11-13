import * as fs from "node:fs/promises";
import * as path from "node:path";
import { iso } from "../core/clock.js";
import { ChironError } from "../core/errors.js";
import { CHIRON_DIR, SCHEMAS } from "../core/version.js";
import type { Lab, LabFormat } from "../domain/schema.js";
import { createTextExclusive, ensureDir, resolveInside, toProjectRel } from "./fsafe.js";
import { newId, PREFIX } from "./ids.js";
import { listKind, persist, type Ctx } from "./records.js";
import { createActivity, readCompetencies } from "./store.js";
import { detectToolchain, type Detected } from "./toolchain.js";

export interface LabFile { path: string; content: string; visibility: "learner" | "hidden" | "reference" }
export interface LabInput {
  competency: string;
  format: LabFormat;
  title?: string | undefined;
  item_id?: string | undefined;
  language?: string | undefined;
  dir?: string | undefined;
  runner_prefix?: string | undefined;
  files: LabFile[];
}

const MAX_TOTAL = 2_000_000;
const slugify = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "lab";

/** A file path inside a lab: relative, POSIX, no `..`, no hidden Chiron folder. */
function cleanRel(p: string): string {
  const rel = p.replace(/\\/g, "/").replace(/^\.\//, "");
  if (!rel || rel.startsWith("/") || /^[a-zA-Z]:/.test(rel) || rel.split("/").some((s) => s === ".." || s === "") || rel.includes("\0")) {
    throw new ChironError("PATH_ESCAPE", `lab file path must be relative and stay inside the lab: ${p}`);
  }
  if (rel.split("/")[0] === CHIRON_DIR) throw new ChironError("INVALID_INPUT", `lab files cannot be written into ${CHIRON_DIR}/: ${p}`);
  return rel;
}

async function exists(abs: string): Promise<boolean> {
  return fs.lstat(abs).then(() => true, () => false);
}

/** The next free `labs/<competency>/<NN>-<slug>` folder. */
async function defaultDir(ctx: Ctx, competency: string, title: string): Promise<string> {
  const parent = `labs/${competency}`;
  let names: string[] = [];
  try { names = await fs.readdir(await resolveInside(ctx.project.root, parent)); } catch { /* none yet */ }
  const used = names.map((n) => Number(/^(\d+)-/.exec(n)?.[1] ?? 0));
  const nn = String(Math.max(0, ...used) + 1).padStart(2, "0");
  return `${parent}/${nn}-${slugify(title)}`;
}

const PRIMM: { step: string; scaffold: "worked_example" | "completion" | "full_problem"; goal: string; success: string }[] = [
  { step: "Predict", scaffold: "worked_example", goal: "Read the given code and write down what it will output, before running it.", success: "A written prediction exists before the code is run." },
  { step: "Run", scaffold: "worked_example", goal: "Run the code and compare the result with the prediction.", success: "The learner states where the prediction was right or wrong and why." },
  { step: "Investigate", scaffold: "worked_example", goal: "Trace the code and answer focused questions about how it works.", success: "The learner explains the role of each key line in their own words." },
  { step: "Modify", scaffold: "completion", goal: "Change the working code so it does something slightly different.", success: "The modified code passes the tests for the new behaviour." },
  { step: "Make", scaffold: "full_problem", goal: "Write a new program that solves a related problem from scratch.", success: "The new program passes its tests without hints." },
];

const TEST_FILE = /(^|\/)(test_[^/]*|[^/]*_test\.[^/]+|[^/]*\.(test|spec)\.[^/]+|tests?\/.+)$/i;

/**
 * Run a toolchain's tests over the lab plus its hidden tests without touching the learner's folder: copy both into a
 * fresh folder under .chiron/cache/checks (ignored by git), run there, delete the copy and keep the exit status. POSIX shell only.
 */
const q = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;
function overlayCommand(cmd: string, hiddenRel: string, tmpRel: string): string {
  return `mkdir -p ${q(tmpRel)} && d=$(mktemp -d ${q(tmpRel)}/check-XXXXXX) && cp -R . "$d"/ && cp -R ${q(hiddenRel)}/. "$d"/ && (cd "$d" && ${cmd}); s=$?; rm -rf "$d"; exit $s`;
}

/** A runner prefix starts one program, so a command with shell operators goes through `sh -c`. */
function prefixed(prefix: string | undefined, cmd: string): string {
  if (!prefix) return cmd;
  return /[;&|<>()$`]/.test(cmd) ? `${prefix} sh -c ${q(cmd)}` : `${prefix} ${cmd}`;
}

const RESERVED_CRATES = new Set(["test", "core", "std", "alloc", "proc_macro", "self", "crate", "super"]);
/** The crate name `cargo new --lib --name <snake>` would need for this folder: `01-own-it` is not a valid crate name. */
export function crateName(dirRel: string): string {
  const n = path.posix.basename(dirRel).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  return !n || /^\d/.test(n) || RESERVED_CRATES.has(n) ? (n ? `lab_${n}` : "lab") : n;
}

/**
 * The files a fresh lab needs before its test command can work, written only where the learner gave none:
 * a Rust lab gets what `cargo new --lib --name <snake>` makes; a Python lab gets `pythonpath = ["."]` for pytest.
 */
async function scaffoldFor(tc: Detected, dirRel: string, dirAbs: string, learner: LabFile[]): Promise<{ command?: string; files: LabFile[] }> {
  const given = (p: string) => learner.some((f) => f.path === p) || exists(path.join(dirAbs, p));
  const files: LabFile[] = [];
  const lang = tc.toolchain.language;
  if (lang === "rust" && !tc.markers.includes("Cargo.toml")) {
    const name = crateName(dirRel);
    files.push({ path: "Cargo.toml", content: `[package]\nname = "${name}"\nversion = "0.1.0"\nedition = "2021"\n\n[dependencies]\n`, visibility: "learner" });
    if (!(await given("src/lib.rs")) && !(await given("src/main.rs"))) files.push({ path: "src/lib.rs", content: "\n", visibility: "learner" });
    return { command: `cargo new --lib --name ${name}`, files };
  }
  if (lang === "python" && !tc.markers.includes("pyproject.toml") && !(await given("pytest.ini"))) {
    files.push({ path: "pyproject.toml", content: "# Lets pytest import the lab's modules from tests in any folder.\n[tool.pytest.ini_options]\npythonpath = [\".\"]\n", visibility: "learner" });
  }
  return { files };
}

/** Format-specific advice, so a lab is usable for what it claims to practise (LEARNING_SCIENCE.md §17). */
function formatWarnings(format: LabFormat, files: LabFile[]): string[] {
  const w: string[] = [];
  const tests = files.filter((f) => TEST_FILE.test(f.path));
  const refs = files.filter((f) => f.visibility === "reference");
  const needsTests: LabFormat[] = ["fill_gap", "modify", "write_to_tests", "kata", "debug", "primm"];
  if (needsTests.includes(format) && tests.length === 0) w.push(`a ${format} lab has no test files: the work can only be judged by rubric`);
  if (["predict_output", "trace", "debug"].includes(format) && refs.length === 0) w.push(`a ${format} lab has no reference file: keep the expected output or the fixed code as a reference`);
  if (format === "parsons") w.push("Parsons ordering is checked by an item with check.mode order: create one with chiron_item_upsert and lab_id");
  if (format === "write_to_tests" && !files.some((f) => f.visibility === "hidden")) w.push("no hidden tests: visible tests alone can be passed by special-casing; add a hidden test for an unseen case");
  return w;
}

/**
 * Create a code lab: learner files in a folder of the project, hidden tests and the reference solution in
 * Chiron's own state. Detects the toolchain first; if none is found nothing is written.
 */
export async function createLab(ctx: Ctx, i: LabInput) {
  const root = ctx.project.root;
  const comps = await readCompetencies(ctx);
  const warnings: string[] = [];
  if (!comps[i.competency]) warnings.push(`competency "${i.competency}" is not defined yet; add it with chiron_competency_upsert`);
  if (i.item_id) {
    const items = await listKind(ctx, "item");
    if (!items.records.some((x) => x.id === i.item_id)) throw new ChironError("NOT_FOUND", `item ${i.item_id} not found`);
  }
  const total = i.files.reduce((n, f) => n + Buffer.byteLength(f.content), 0);
  if (total > MAX_TOTAL) throw new ChironError("FILE_TOO_LARGE", `lab files total ${total} bytes (limit ${MAX_TOTAL})`);
  // Agents often repeat the visibility as a folder ("hidden/test_x.py"); the state folder already says it.
  const files = i.files.map((f) => {
    const rel = cleanRel(f.path);
    return { ...f, path: f.visibility !== "learner" && rel.startsWith(`${f.visibility}/`) && rel.length > f.visibility.length + 1 ? rel.slice(f.visibility.length + 1) : rel };
  });
  // Learner-facing text must not point at the answer key: the learner reads these files before any attempt.
  for (const f of files) {
    if (f.visibility === "learner" && /(\.(md|txt|rst)$|(^|\/)readme[^/]*$)/i.test(f.path) && /\.chiron\/|(^|[\s`'"(/])(hidden|reference)\//i.test(f.content)) {
      throw new ChironError("INVALID_INPUT", `learner file ${f.path} names hidden or reference paths`, "Describe the task only; say 'I will run extra checks' without naming where they live.");
    }
  }
  const seen = new Set<string>();
  for (const f of files) {
    const key = `${f.visibility}:${f.path}`;
    if (seen.has(key)) throw new ChironError("INVALID_INPUT", `file listed twice: ${f.path}`);
    seen.add(key);
  }
  const title = i.title ?? `${i.format.replace(/_/g, " ")} ${i.competency}`;
  const dirRel = i.dir ? cleanRel(i.dir) : await defaultDir(ctx, i.competency, title);
  const dirAbs = await resolveInside(root, dirRel);
  const prefix = i.runner_prefix ?? ctx.project.meta.settings?.runner_prefix;
  if (prefix !== undefined && !/^[^\r\n\0]{1,200}$/.test(prefix)) throw new ChironError("INVALID_INPUT", "runner_prefix must be one line of at most 200 characters");

  const tc = await detectToolchain({ language: i.language, dir: dirAbs, root: await fs.realpath(root), files: files.filter((f) => f.visibility === "learner"), env: ctx.rt.env, platform: ctx.rt.platform, prefixed: prefix !== undefined });
  const scaffold = await scaffoldFor(tc, dirRel, dirAbs, files.filter((f) => f.visibility === "learner"));
  files.push(...scaffold.files);
  const learner = files.filter((f) => f.visibility === "learner");
  warnings.push(...tc.warnings, ...formatWarnings(i.format, files));
  const testCommand = prefixed(prefix, tc.test_command);
  const miss = tc.missing;
  if (miss) warnings.push(`${miss.reason}: the files were written, but the tests cannot run here. To run them, ${miss.install} (ask before installing anything), or pass runner_prefix`);

  const id = newId(PREFIX.lab, ctx.rt.clock);
  const stateRel = `${CHIRON_DIR}/labs/${id}`;
  const target = (f: LabFile) => (f.visibility === "learner" ? `${dirRel}/${f.path}` : `${stateRel}/${f.visibility}/${f.path}`);
  // Check every destination before writing any: a lab is created whole or not at all.
  const abs = new Map<LabFile, string>();
  for (const f of files) {
    const a = await resolveInside(root, target(f));
    if (await exists(a)) throw new ChironError("FILE_EXISTS", `refusing to overwrite ${target(f)}`, "Choose another dir; Chiron never overwrites learner files.");
    abs.set(f, a);
  }
  const hiddenRel = path.relative(dirAbs, path.join(await fs.realpath(root), CHIRON_DIR, "labs", id, "hidden")).split(path.sep).join("/");
  const hasHidden = files.some((f) => f.visibility === "hidden");
  const learnerTests = learner.some((f) => TEST_FILE.test(f.path));
  const tmpRel = path.relative(dirAbs, path.join(await fs.realpath(root), CHIRON_DIR, "cache", "checks")).split(path.sep).join("/");
  // pytest collects only test_*.py and *_test.py from a folder; any other hidden file has to be named on the command line.
  const PYTEST = /(^|\/)(test_[^/]*|[^/]*_test)\.py$/;
  const hiddenPy = files.filter((f) => f.visibility === "hidden" && f.path.endsWith(".py"));
  const hiddenArg = tc.toolchain.language === "python" && hiddenPy.some((f) => !PYTEST.test(f.path)) ? hiddenPy.map((f) => `${hiddenRel}/${f.path}`).join(" ") : hiddenRel;
  const hiddenCmd = !hasHidden ? undefined
    : tc.hidden_test_command ? prefixed(prefix, tc.hidden_test_command(hiddenArg)!)
      : ctx.rt.platform !== "win32" && dirRel !== "." ? overlayCommand(testCommand, hiddenRel, tmpRel) : undefined;

  await ensureDir(root, dirRel);
  const created: string[] = [];
  for (const f of files) {
    await ensureDir(root, path.posix.dirname(target(f)));
    await createTextExclusive(abs.get(f)!, f.content);
    created.push(toProjectRel(root, abs.get(f)!));
  }

  const activities: string[] = [];
  if (i.format === "primm") {
    let prev: string | undefined;
    for (const s of PRIMM) {
      const r = await createActivity(ctx, {
        title: `${s.step}: ${title}`.slice(0, 300), kind: "programming", role: "practice", scaffold: s.scaffold, goal: s.goal, success_condition: s.success,
        competencies: [i.competency], uncategorized: false, sources: [], relations: prev ? { follows: prev } : {},
        ...(learner[0] ? { challenge_file: `${dirRel}/${learner[0].path}` } : {}),
      } as never);
      prev = r.activity.id;
      activities.push(prev);
    }
  }

  const rec: Lab = {
    schema: SCHEMAS.lab, id, project_id: ctx.project.meta.id, competency: i.competency, ...(i.item_id ? { item_id: i.item_id } : {}),
    format: i.format, title, dir: dirRel, toolchain: tc.toolchain, test_command: testCommand,
    ...(hiddenCmd ? { hidden_test_command: hiddenCmd } : {}), ...(prefix ? { runner_prefix: prefix } : {}), ...(miss ? { not_run: miss } : {}),
    learner_files: learner.map((f) => f.path), hidden_files: files.filter((f) => f.visibility === "hidden").map((f) => f.path),
    reference_files: files.filter((f) => f.visibility === "reference").map((f) => f.path), activities, created_at: iso(ctx.rt.clock.now()),
  };
  if (hasHidden && !rec.hidden_test_command) warnings.push(`hidden tests cannot be run in place here: copy the lab and ${stateRel}/hidden into a folder under ${CHIRON_DIR}/cache/checks, run ${testCommand} there, then delete the copy`);
  const uncollected = tc.toolchain.language === "python" ? learner.filter((f) => f.path.endsWith(".py") && /(^|\/)(check|tests?|examples?)[^/]*\.py$/i.test(f.path) && !PYTEST.test(f.path)).map((f) => f.path) : [];
  if (uncollected.length) warnings.push(`pytest collects only test_*.py and *_test.py files, so ${uncollected.join(", ")} will not run: rename ${uncollected.length > 1 ? "them" : "it"} (for example test_examples.py)`);
  if (!learnerTests) warnings.push(hasHidden
    ? "the learner folder has no tests, so test_command checks nothing (pytest collects 0 items, cargo test passes vacuously): judge the work with hidden_test_command and tell the learner only pass or fail per case"
    : "the learner folder has no tests, so test_command checks nothing: give the learner another way to check the work");
  const saved = await persist(ctx, "lab", rec);
  return {
    lab_id: saved.id, dir: saved.dir, language: saved.toolchain.language, toolchain: saved.toolchain, test_command: saved.test_command,
    ...(saved.hidden_test_command ? { hidden_test_command: saved.hidden_test_command } : {}),
    run_from: saved.dir, hidden_dir: `${stateRel}/hidden`, ...(saved.reference_files.length ? { reference_dir: `${stateRel}/reference` } : {}),
    created_files: created, ...(scaffold.files.length ? { scaffold: { ...(scaffold.command ? { command: scaffold.command } : {}), files: scaffold.files.map((f) => f.path) } } : {}),
    ...(activities.length ? { activities } : {}), warnings, learner_can_run_tests: learnerTests && !miss,
    ...(miss ? {
      not_run: miss,
      check: { id: "tests", kind: "test_run", description: `the lab's tests (${saved.test_command})`, status: "not_run", executed_by: "nobody", command: saved.test_command, reason_not_run: miss.reason },
    } : {}),
    learner_brief: `Your files are in ${dirRel}/ (${rec.learner_files.join(", ")}).` + (miss ? ` The tests cannot be run on this machine yet (${miss.install}). Tell me when you want your work read.`
      : learnerTests ? ` Run \`${saved.test_command}\` there to check your work.` : " Tell me when you want your work checked."),
    note: "Chiron does not run these commands. Run them from run_from, then record the real result as a test_run check (executed_by, command, output_sha256). Never show hidden or reference files to the learner before an attempt.",
  };
}

/** One lab, without the content of hidden or reference files. */
export async function getLab(ctx: Ctx, id: string): Promise<Lab> {
  const { records } = await listKind(ctx, "lab");
  const lab = records.find((l) => l.id === id);
  if (!lab) throw new ChironError("NOT_FOUND", `lab ${id} not found`);
  return lab;
}
