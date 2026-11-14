// The publish-time version rule. Claude Code pins an installed plugin to the `version` in its plugin.json and updates
// it only when that version changes, so publishing changed code under the same version would never reach anyone.
// A publish whose tree differs from the published one must therefore carry a higher semantic version.
// Run directly (`node scripts/release-version.mjs [--remote <name>]`) it checks build/marketplace against the remote
// `marketplace` branch, which is what CI does before it publishes.
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// semver.org 2.0.0, the suggested regular expression.
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;
export const PLUGIN_MANIFEST = "plugins/chiron/.claude-plugin/plugin.json";
const FILES = "package.json, plugin.json and .claude-plugin/plugin.json";

export const isSemver = (v) => typeof v === "string" && SEMVER.test(v);

/** Semver precedence (spec item 11): negative when a < b, 0 when equal (build metadata ignored), positive when a > b. */
export function compareSemver(a, b) {
  const [, ...pa] = SEMVER.exec(a) ?? [];
  const [, ...pb] = SEMVER.exec(b) ?? [];
  if (!pa.length || !pb.length) throw new Error(`not a semantic version: ${pa.length ? b : a}`);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return Number(pa[i]) - Number(pb[i]);
  const [ra, rb] = [pa[3], pb[3]];
  if (ra === rb) return 0;
  if (ra === undefined) return 1;
  if (rb === undefined) return -1;
  const xa = ra.split("."), xb = rb.split(".");
  for (let i = 0; i < Math.min(xa.length, xb.length); i++) {
    const [x, y] = [xa[i], xb[i]];
    if (x === y) continue;
    const [nx, ny] = [/^\d+$/.test(x), /^\d+$/.test(y)];
    if (nx && ny) return Number(x) - Number(y);
    if (nx !== ny) return nx ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return xa.length - xb.length;
}

/** Why this publish must not happen, or null when it may. `published` is undefined when nothing is published yet. */
export function versionVerdict({ version, published, sameTree }) {
  if (!isSemver(version)) return `v${version} is not a semantic version (MAJOR.MINOR.PATCH); fix it in ${FILES}`;
  if (published === undefined || sameTree) return null;
  if (!isSemver(published)) return null;
  const c = compareSemver(version, published);
  if (c === 0) return `v${version} is already published with different code; hosts update only when the version changes, so raise it in ${FILES}`;
  if (c < 0) return `v${version} is lower than the published v${published}; raise it above v${published} in ${FILES}`;
  return null;
}

/** The tree object of `dir`, staged through a private index so the checkout's own index and ignore rules stay untouched. */
export function treeOf(git, dir) {
  const tmp = mkdtempSync(join(tmpdir(), "chiron-tree-"));
  try {
    const env = { GIT_INDEX_FILE: join(tmp, "index") };
    git(["--work-tree", dir, "add", "--all", "--force", "."], env);
    return git(["write-tree"], env);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** The plugin version recorded under `rev` (a commit, tree or ref), or undefined when there is none. */
export function publishedVersion(git, rev) {
  try { return JSON.parse(git(["show", `${rev}:${PLUGIN_MANIFEST}`])).version; } catch { return undefined; }
}

/**
 * The published `branch` on `remote`, fetched into refs/remotes/<remote>/<branch>: its tree and version, or undefined
 * only when the remote answers that it has no such branch. Any other failure (an unreachable remote, bad credentials)
 * throws, so an unknown published version never reads as "nothing published yet" and the rule fails closed.
 */
export function fetchPublished(git, remote, branch = "marketplace") {
  try {
    git(["ls-remote", "--exit-code", "--heads", remote, `refs/heads/${branch}`]);
  } catch (e) {
    if (e?.status === 2) return undefined; // git ls-remote --exit-code: no matching ref
    throw new Error(`cannot read ${remote}/${branch}: ${String(e?.stderr ?? e?.message ?? e).trim()}`);
  }
  const ref = `refs/remotes/${remote}/${branch}`;
  git(["fetch", "--quiet", remote, `+refs/heads/${branch}:${ref}`]);
  return { ref, tree: git(["rev-parse", `${ref}^{tree}`]), version: publishedVersion(git, ref) };
}

/**
 * The CI step outputs of the build check. A build the branch already holds is not committed again (that commit would be
 * a new, unsigned one with the same tree), so `already_published` tells the publish step to skip, and `marketplace_sha`
 * names the commit already published for the release record. A new build carries no sha here: the publish step adds it.
 */
export function checkOutputs({ sameTree, publishedSha }) {
  if (!sameTree) return { already_published: "false" };
  if (!/^[0-9a-f]{40}$/.test(publishedSha ?? "")) throw new Error(`the published commit must be a full commit id (got ${publishedSha ?? "nothing"})`);
  return { already_published: "true", marketplace_sha: publishedSha };
}

/** `outputs` in the `$GITHUB_OUTPUT` file format: one `key=value` line each. */
export const githubOutput = (outputs) => Object.entries(outputs).map(([k, v]) => `${k}=${v}\n`).join("");

/**
 * The `git commit-tree` arguments that publish `tree` as a child of `parent`, the current head of the published branch,
 * so every publish is a plain fast-forward (history is kept, nothing is force-pushed). `parent` is undefined only for
 * the very first publish, which is then a root commit.
 */
export function publishCommitArgs({ tree, parent, message, sign }) {
  for (const [k, v] of Object.entries({ tree, ...(parent === undefined ? {} : { parent }) })) {
    if (!/^[0-9a-f]{40}$/.test(v ?? "")) throw new Error(`${k} must be a full object id (got ${v ?? "nothing"})`);
  }
  return ["commit-tree", ...(sign ? ["-S"] : []), ...(parent ? ["-p", parent] : []), tree, "-m", message];
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const args = process.argv.slice(2);
  const remote = args.includes("--remote") ? args[args.indexOf("--remote") + 1] : "origin";
  const git = (a, env) => execFileSync("git", a, { cwd: root, env: { ...process.env, ...env }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  let pub;
  try { pub = fetchPublished(git, remote); } catch (e) { console.error(`release-version: ${e.message}`); process.exit(1); }
  const sameTree = pub?.tree === treeOf(git, join(root, "build", "marketplace"));
  const why = versionVerdict({ version, published: pub?.version, sameTree });
  if (why) { console.error(`release-version: ${why}`); process.exit(1); }
  if (process.env.GITHUB_OUTPUT) {
    const outputs = checkOutputs({ sameTree, publishedSha: sameTree ? git(["rev-parse", pub.ref]) : undefined });
    appendFileSync(process.env.GITHUB_OUTPUT, githubOutput(outputs));
  }
  console.log(sameTree ? `release-version: ${remote}/marketplace already holds this v${version} build` : `release-version: v${version} may be published`);
}
