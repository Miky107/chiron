// Builds the standalone executables that bin/chiron downloads, one per platform, with `bun build --compile`:
//   build/bin/chiron-<platform>      the executable (Bun runtime + the bundled CLI, which also serves `chiron mcp`)
//   build/bin/chiron-<platform>.gz   what the launcher downloads (about 40% of the size)
//   build/bin/SHA256SUMS             `<sha256>  <file>` for every file above; the launcher checks both forms
// They are uploaded to the GitHub release of the tag, never committed to the marketplace branch.
// Usage: node scripts/compile.mjs [--only <platform>[,<platform>]] [--host]   (BUN=<path> picks the bun binary)
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

/**
 * Platform (as the launcher names it) -> Bun compile target. The x64 builds use Bun's baseline runtime, which runs on
 * CPUs without AVX2 (older machines and some virtual machines); the Linux builds need glibc.
 */
export const TARGETS = {
  "darwin-arm64": "bun-darwin-arm64",
  "darwin-x64": "bun-darwin-x64-baseline",
  "linux-x64": "bun-linux-x64-baseline",
  "linux-arm64": "bun-linux-arm64",
};

/** The launcher's name for the machine running this script. */
export const hostPlatform = (platform = process.platform, arch = process.arch) => `${platform}-${arch === "x64" ? "x64" : "arm64"}`;

/** Which platforms to build: every target, the ones `--only` lists, or the host's with `--host`. */
export function selectPlatforms(args, host = hostPlatform()) {
  const only = args.includes("--host") ? [host] : args.includes("--only") ? String(args[args.indexOf("--only") + 1] ?? "").split(",") : Object.keys(TARGETS);
  const unknown = only.filter((p) => !(p in TARGETS));
  if (unknown.length) throw new Error(`no compile target for ${unknown.join(", ")} (known: ${Object.keys(TARGETS).join(", ")})`);
  return only;
}

export const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

/** SHA256SUMS text for `{file: bytes}`, sorted by file name so the same inputs give the same bytes. */
export const sha256sums = (files) =>
  Object.keys(files).sort().map((f) => `${sha256(files[f])}  ${f}\n`).join("");

/** The `bun build` arguments for one platform. */
export const bunArgs = ({ target, version, outfile }) => [
  "build", "--compile", `--target=${target}`, `--define`, `__CHIRON_VERSION__=${JSON.stringify(version)}`, "src/cli.ts", "--outfile", outfile,
];

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const out = join(root, "build", "bin");
  const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  let platforms;
  try { platforms = selectPlatforms(process.argv.slice(2)); } catch (e) { console.error(`compile: ${e.message}`); process.exit(1); }
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const files = {};
  for (const p of platforms) {
    const name = `chiron-${p}`;
    execFileSync(process.env.BUN ?? "bun", bunArgs({ target: TARGETS[p], version, outfile: join(out, name) }), { cwd: root, stdio: ["ignore", "ignore", "inherit"] });
    files[name] = readFileSync(join(out, name));
    files[`${name}.gz`] = gzipSync(files[name], { level: 9 });
    writeFileSync(join(out, `${name}.gz`), files[`${name}.gz`]);
    console.log(`compiled ${name} v${version}: ${(files[name].length / 1e6).toFixed(1)} MB, ${(files[`${name}.gz`].length / 1e6).toFixed(1)} MB gzipped`);
  }
  writeFileSync(join(out, "SHA256SUMS"), sha256sums(files));
}
