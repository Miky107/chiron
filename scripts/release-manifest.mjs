// Writes the per-release machine-readable record that installers pin against, and the plugin archive it hashes:
//   build/release/release.json         {schema, name, version, git_sha, marketplace_sha, marketplace_tree, assets, files}
//   build/release/<name>-<version>.tar.gz   `git archive` of plugins/<name> in the published marketplace commit, stamped
//                                           with that commit's time so anyone can rebuild it and get the same sha256
// The plugin is platform-independent (Node), so it has one asset, keyed "any". Both files are uploaded to the GitHub
// release of the tag by the marketplace workflow.
// Usage: node scripts/release-manifest.mjs --marketplace-sha <commit> [--git-sha <commit>] [--out <dir>]
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isSemver } from "./release-version.mjs";

export const SCHEMA = 1;
const SHA1 = /^[0-9a-f]{40}$/;

export const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

/**
 * The plugin folder of a marketplace commit as a .tar.gz, byte for byte the same on every run. Archiving a tree (as
 * opposed to a commit) stamps each entry with the current time, so the time is pinned to the commit's own.
 */
export function pluginArchive(git, commit, name) {
  const time = String(git(["log", "-1", "--format=%ct", commit])).trim();
  return git(["archive", "--format=tar.gz", `--mtime=@${time}`, `--prefix=${name}/`, `${commit}:plugins/${name}`], "buffer");
}

/** The release record. Throws on a field that would make it unusable to a pinning installer. */
export function releaseRecord({ name, version, gitSha, marketplaceSha, marketplaceTree, assets }) {
  if (!isSemver(version)) throw new Error(`not a semantic version: ${version}`);
  for (const [k, v] of Object.entries({ git_sha: gitSha, marketplace_sha: marketplaceSha, marketplace_tree: marketplaceTree })) {
    if (!SHA1.test(v ?? "")) throw new Error(`${k} must be a full commit or tree id (got ${v ?? "nothing"})`);
  }
  const files = {}, sums = {};
  for (const [platform, { file, sha256: sum }] of Object.entries(assets)) {
    if (!/^[0-9a-f]{64}$/.test(sum)) throw new Error(`asset ${platform} has no sha256`);
    files[platform] = file;
    sums[platform] = sum;
  }
  return { schema: SCHEMA, name, version, git_sha: gitSha, marketplace_sha: marketplaceSha, marketplace_tree: marketplaceTree, assets: sums, files };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const args = process.argv.slice(2);
  const opt = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
  const git = (a, enc = "utf8") => execFileSync("git", a, { cwd: root, encoding: enc, stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 28 });
  const die = (m) => { console.error(`release-manifest: ${m}`); process.exit(1); };
  const { name, version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const marketplaceSha = opt("--marketplace-sha");
  if (!marketplaceSha) die("--marketplace-sha is required");
  const out = resolve(root, opt("--out", "build/release"));
  try {
    const published = JSON.parse(git(["show", `${marketplaceSha}:plugins/${name}/.claude-plugin/plugin.json`])).version;
    if (published !== version) die(`${marketplaceSha.slice(0, 12)} holds v${published}, not v${version}`);
    const file = `${name}-${version}.tar.gz`;
    const tgz = pluginArchive(git, marketplaceSha, name);
    const record = releaseRecord({
      name, version,
      gitSha: opt("--git-sha", process.env.GITHUB_SHA ?? git(["rev-parse", "HEAD"]).trim()),
      marketplaceSha: git(["rev-parse", `${marketplaceSha}^{commit}`]).trim(),
      marketplaceTree: git(["rev-parse", `${marketplaceSha}^{tree}`]).trim(),
      assets: { any: { file, sha256: sha256(tgz) } },
    });
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, file), tgz);
    writeFileSync(join(out, "release.json"), JSON.stringify(record, null, 2) + "\n");
    console.log(`release-manifest: ${join(out, "release.json")} (v${version}, marketplace ${record.marketplace_sha.slice(0, 12)})`);
  } catch (e) {
    die(e.message);
  }
}
