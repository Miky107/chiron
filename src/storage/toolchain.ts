import * as fs from "node:fs/promises";
import * as path from "node:path";
import { ChironError } from "../core/errors.js";
import type { Toolchain } from "../domain/schema.js";

// Toolchain detection for code labs. Chiron never executes anything: it only reads marker files and looks
// for executables on PATH with stat, then tells the agent which command to run.

interface Lang { exe: string[]; ext: string[]; install: string; needsMarker?: string }
export const LANGUAGES: Record<string, Lang> = {
  python: { exe: ["uv", "python3", "python"], ext: [".py"], install: "install Python 3 (python.org) or uv (docs.astral.sh/uv)" },
  javascript: { exe: ["node"], ext: [".js", ".mjs", ".cjs"], install: "install Node.js 22 or newer (nodejs.org)" },
  typescript: { exe: ["node", "deno"], ext: [".ts", ".mts"], install: "install Node.js 22 or newer (nodejs.org)" },
  rust: { exe: ["cargo"], ext: [".rs"], install: "install Rust with rustup (rustup.rs)", needsMarker: "Cargo.toml" },
  go: { exe: ["go"], ext: [".go"], install: "install Go (go.dev/dl)", needsMarker: "go.mod" },
  cpp: { exe: ["cmake"], ext: [".c", ".cc", ".cpp", ".h", ".hpp"], install: "install CMake and a C/C++ compiler", needsMarker: "CMakeLists.txt" },
  haskell: { exe: ["cabal"], ext: [".hs"], install: "install GHC and cabal with ghcup (haskell.org/ghcup)", needsMarker: "*.cabal" },
};
const ALIASES: Record<string, string> = { py: "python", python3: "python", js: "javascript", node: "javascript", ts: "typescript", rs: "rust", golang: "go", c: "cpp", "c++": "cpp", hs: "haskell" };

export interface Env { PATH?: string | undefined; PATHEXT?: string | undefined }

/** Find an executable on PATH by looking at the filesystem only (no process is started). */
export async function onPath(name: string, env: Env, platform: string = process.platform): Promise<string | undefined> {
  const dirs = (env.PATH ?? "").split(platform === "win32" ? ";" : ":").filter(Boolean);
  const exts = platform === "win32" ? (env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";") : [""];
  for (const d of dirs) {
    for (const e of exts) {
      const p = path.join(d, name + e);
      try {
        const st = await fs.stat(p);
        if (st.isFile() && (platform === "win32" || (st.mode & 0o111) !== 0)) return p;
      } catch { /* not here */ }
    }
  }
  return undefined;
}

export interface DetectInput {
  language?: string | undefined;
  /** Absolute lab folder (may not exist yet). */
  dir: string;
  /** Marker search stops here (the project root). */
  root: string;
  /** Learner files about to be written, relative to `dir`, with their content. */
  files: { path: string; content: string }[];
  env: Env;
  platform?: string | undefined;
  /** A runner prefix supplies the toolchain, so an executable missing from PATH is not missing. */
  prefixed?: boolean | undefined;
}
/** Why the tests cannot run on this machine: the lab is still written, and its check is recorded as not_run. */
export interface Missing { reason: string; install: string; available: string[] }
export interface Detected {
  toolchain: Toolchain; test_command: string; hidden_test_command?: (hiddenRel: string) => string | undefined; warnings: string[];
  /** Marker files found in the lab, the files about to be written, or its parent folders up to the project. */
  markers: string[];
  missing?: Missing;
}

const MARKERS = ["package.json", "pyproject.toml", "requirements.txt", "Cargo.toml", "go.mod", "CMakeLists.txt", "deno.json", "*.cabal", "Makefile"] as const;
const MARKER_LANG: Record<string, string> = {
  "package.json": "javascript", "pyproject.toml": "python", "requirements.txt": "python", "Cargo.toml": "rust", "go.mod": "go",
  "CMakeLists.txt": "cpp", "deno.json": "typescript", "*.cabal": "haskell",
};

/** Markers present in `dir` or the files about to be written there: name → content. */
async function markersIn(dir: string, files: DetectInput["files"]): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  for (const f of files) if (!f.path.includes("/")) found.set(f.path.endsWith(".cabal") ? "*.cabal" : f.path, f.content);
  let names: string[] = [];
  try { names = await fs.readdir(dir); } catch { return found; }
  for (const n of names) {
    const key = n.endsWith(".cabal") ? "*.cabal" : n;
    if (!(MARKERS as readonly string[]).includes(key) || found.has(key)) continue;
    try { found.set(key, (await fs.readFile(path.join(dir, n), "utf8")).slice(0, 200_000)); } catch { /* unreadable marker: ignore */ }
  }
  return found;
}

function jsCommand(pkg: string | undefined): string {
  if (!pkg) return "node --test";
  try {
    const j = JSON.parse(pkg) as { scripts?: Record<string, string>; dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    const deps = { ...j.dependencies, ...j.devDependencies };
    if (j.scripts?.["test"]) return "npm test";
    if (deps["vitest"]) return "npx vitest run";
    if (deps["jest"]) return "npx jest";
  } catch { /* not JSON: fall through */ }
  return "node --test";
}

async function commandFor(lang: string, markers: Map<string, string>, i: DetectInput): Promise<{ cmd: string; hidden?: (h: string) => string; exe?: string; warnings: string[] }> {
  const has = (n: string) => markers.has(n);
  const warnings: string[] = [];
  const need = LANGUAGES[lang]!.needsMarker;
  // Rust labs without a Cargo.toml get one written (see labs.ts), so only the others need a warning.
  if (need && !has(need) && lang !== "rust") warnings.push(`no ${need} in the lab or its parent folders: include one in files so the test command works`);
  switch (lang) {
    case "python": {
      const uv = await onPath("uv", i.env, i.platform);
      const py = uv ? "uv" : (await onPath("python3", i.env, i.platform)) ? "python3" : (await onPath("python", i.env, i.platform)) ? "python" : "python3";
      // `python -m pytest` puts the lab folder (the cwd) on sys.path, so visible and hidden tests import learner modules
      // the same way. Without a pyproject of the learner's own, uv must not adopt the lab as a project.
      const run = uv ? (has("pyproject.toml") ? "uv run python -m pytest" : "uv run --no-project --with pytest python -m pytest") : `${py} -m pytest`;
      return { cmd: run, hidden: (h) => `${run} ${h}`, exe: py, warnings };
    }
    case "javascript":
    case "typescript": {
      if (has("deno.json")) return { cmd: "deno test", hidden: (h) => `deno test ${h}`, exe: "deno", warnings };
      return { cmd: jsCommand(markers.get("package.json")), hidden: (h) => `node --test ${h}`, exe: "node", warnings };
    }
    case "rust": return { cmd: "cargo test", exe: "cargo", warnings };
    case "go": return { cmd: "go test ./...", exe: "go", warnings };
    case "cpp": return { cmd: "cmake -S . -B build && cmake --build build && ctest --test-dir build", exe: "cmake", warnings };
    case "haskell": return { cmd: "cabal test", exe: "cabal", warnings };
    default: return { cmd: "make test", exe: "make", warnings };
  }
}

async function available(i: DetectInput): Promise<string[]> {
  const out: string[] = [];
  for (const [lang, l] of Object.entries(LANGUAGES)) for (const e of l.exe) if (await onPath(e, i.env, i.platform)) { out.push(lang); break; }
  return out;
}

/** No language could be chosen at all: there is nothing to scaffold, so this one still fails. */
async function unknown(i: DetectInput, why: string): Promise<never> {
  const avail = await available(i);
  const hint = "pass language explicitly, or include a marker file (package.json, pyproject.toml, Cargo.toml, go.mod, ...)";
  throw new ChironError("TOOLCHAIN_MISSING", `${why}; no files were written`, `${hint}. Toolchains found on PATH: ${avail.join(", ") || "none"}.`, { available: avail });
}

async function lacking(i: DetectInput, exe: string, reason: string, install: string, warnings: string[]): Promise<Missing | undefined> {
  if (await onPath(exe, i.env, i.platform)) return undefined;
  if (i.prefixed) { warnings.push(`${exe} is not on PATH: the commands run through the runner prefix`); return undefined; }
  return { reason, install, available: await available(i) };
}

/** Explicit language → marker files in the lab and its parents (up to the project) → file extensions → PATH. */
export async function detectToolchain(i: DetectInput): Promise<Detected> {
  const markers = new Map<string, string>();
  for (let d = i.dir, first = true; ; first = false) {
    for (const [k, v] of await markersIn(d, first ? i.files : [])) if (!markers.has(k)) markers.set(k, v);
    if (path.relative(i.root, d) === "" || !d.startsWith(i.root)) break;
    const up = path.dirname(d);
    if (up === d) break;
    d = up;
  }
  let lang: string | undefined;
  let by: string;
  if (i.language) {
    const k = i.language.toLowerCase();
    lang = ALIASES[k] ?? k;
    if (!LANGUAGES[lang]) throw new ChironError("INVALID_INPUT", `unknown language ${i.language}`, `supported: ${Object.keys(LANGUAGES).join(", ")}`);
    by = "language";
  } else {
    const m = MARKERS.find((n) => markers.has(n) && (n !== "Makefile" || /^test\s*:/m.test(markers.get(n)!)));
    if (m === "Makefile") {
      const warnings: string[] = [];
      const miss = await lacking(i, "make", "the Makefile has a test target but make is not on PATH", "install make (and a compiler) with the system package manager", warnings);
      return { toolchain: { name: "make", language: "other", detected_by: "marker:Makefile" }, test_command: "make test", warnings, markers: [...markers.keys()], ...(miss ? { missing: miss } : {}) };
    }
    if (m) { lang = MARKER_LANG[m]!; by = `marker:${m}`; }
    else {
      const counts = new Map<string, number>();
      for (const f of i.files) for (const [l, spec] of Object.entries(LANGUAGES)) if (spec.ext.includes(path.extname(f.path).toLowerCase())) counts.set(l, (counts.get(l) ?? 0) + 1);
      const best = [...counts].sort((a, b) => b[1] - a[1])[0];
      if (best) { lang = best[0]; by = `extension:${LANGUAGES[best[0]]!.ext[0]}`; }
      else {
        lang = (await available(i))[0];
        if (!lang) return unknown(i, "no language given, no marker file and no known toolchain on PATH");
        by = "path";
      }
    }
  }
  const c = await commandFor(lang, markers, i);
  const exe = c.exe ?? LANGUAGES[lang]!.exe[0]!;
  const miss = await lacking(i, exe, `${lang} toolchain not found on PATH (looked for ${exe})`, LANGUAGES[lang]!.install, c.warnings);
  return {
    toolchain: { name: exe, language: lang, detected_by: by === "path" ? `path:${exe}` : by },
    test_command: c.cmd,
    ...(c.hidden ? { hidden_test_command: c.hidden } : {}),
    warnings: c.warnings,
    markers: [...markers.keys()],
    ...(miss ? { missing: miss } : {}),
  };
}
