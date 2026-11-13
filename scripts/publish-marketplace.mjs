// Rebuilds build/marketplace from a clean checkout and force-updates the `marketplace` branch with it, as one
// orphan commit. The tree is a pure function of the source commit, so running it twice publishes nothing new, and a
// tree that differs from the published one must carry a higher version (scripts/release-version.mjs).
// Usage: pnpm release:marketplace [--dry-run] [--force] [--remote <name>]
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { publishedVersion, treeOf, versionVerdict } from "./release-version.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const dry = args.includes("--dry-run");
const force = args.includes("--force");
const remote = args.includes("--remote") ? args[args.indexOf("--remote") + 1] : "origin";
const BRANCH = "marketplace";
const git = (a, env) => execFileSync("git", a, { cwd: root, env: { ...process.env, ...env }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const die = (m) => { console.error(`release:marketplace: ${m}`); process.exit(1); };

if (git(["status", "--porcelain"])) die("the working tree has uncommitted changes; commit or stash them so the branch matches a commit");
const head = git(["rev-parse", "HEAD"]);
const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

for (const s of ["release.mjs", "smoke.mjs"]) execFileSync(process.execPath, [join(root, "scripts", s)], { cwd: root, stdio: "inherit" });

const tree = treeOf(git, join(root, "build", BRANCH));

let remoteTree = "";
try {
  git(["fetch", "--quiet", remote, `+refs/heads/${BRANCH}:refs/remotes/${remote}/${BRANCH}`]);
  remoteTree = git(["rev-parse", `refs/remotes/${remote}/${BRANCH}^{tree}`]);
} catch {
  // No published branch yet.
}
// Hosts update only when the version changes, so changed code needs a higher version; --force does not bypass this.
const why = versionVerdict({ version, published: remoteTree ? publishedVersion(git, `refs/remotes/${remote}/${BRANCH}`) : undefined, sameTree: remoteTree === tree });
if (why) die(why);
if (remoteTree === tree && !force) {
  console.log(`${remote}/${BRANCH} already holds this build (tree ${tree.slice(0, 12)}); nothing to publish`);
  process.exit(0);
}
if (dry) {
  console.log(`dry run: would publish tree ${tree.slice(0, 12)} (v${version} from ${head.slice(0, 12)}) to ${remote}/${BRANCH}`);
  process.exit(0);
}
// commit-tree ignores commit.gpgSign, so honour it here: the branch is signed exactly when main's commits are.
let sign = false;
try { sign = git(["config", "--type=bool", "commit.gpgSign"]) === "true"; } catch { /* unset */ }
const commit = git(["commit-tree", ...(sign ? ["-S"] : []), tree, "-m", `release: Chiron marketplace v${version} from ${head.slice(0, 12)}`]);
git(["update-ref", `refs/heads/${BRANCH}`, commit]);
execFileSync("git", ["push", "--force", remote, `refs/heads/${BRANCH}:refs/heads/${BRANCH}`], { cwd: root, stdio: "inherit" });
console.log(`published ${remote}/${BRANCH} at ${commit} (tree ${tree.slice(0, 12)}, v${version} from ${head.slice(0, 12)})`);
