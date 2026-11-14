// Rebuilds build/marketplace from a clean checkout and publishes it on the `marketplace` branch as a new commit whose
// parent is the branch's current head, pushed as a plain fast-forward: the branch keeps its history and is never
// force-pushed (a concurrent publish makes the push fail instead of being overwritten). The tree is a pure function
// of the source commit, so running it twice publishes nothing new, and a tree that differs from the published one
// must carry a higher version (scripts/release-version.mjs).
// Usage: pnpm release:marketplace [--dry-run] [--force] [--prebuilt] [--remote <name>]
//   --force     publish even when the branch already holds this tree (still a fast-forward)
//   --prebuilt  reuse build/marketplace as `pnpm check` left it (CI) instead of rebuilding and smoke-testing it
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { fetchPublished, githubOutput, publishCommitArgs, treeOf, versionVerdict } from "./release-version.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const dry = args.includes("--dry-run");
const force = args.includes("--force");
const prebuilt = args.includes("--prebuilt");
const remote = args.includes("--remote") ? args[args.indexOf("--remote") + 1] : "origin";
const BRANCH = "marketplace";
const git = (a, env) => execFileSync("git", a, { cwd: root, env: { ...process.env, ...env }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const die = (m) => { console.error(`release:marketplace: ${m}`); process.exit(1); };

if (git(["status", "--porcelain"])) die("the working tree has uncommitted changes; commit or stash them so the branch matches a commit");
const head = git(["rev-parse", "HEAD"]);
const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

if (!prebuilt) for (const s of ["release.mjs", "smoke.mjs"]) execFileSync(process.execPath, [join(root, "scripts", s)], { cwd: root, stdio: "inherit" });

const tree = treeOf(git, join(root, "build", BRANCH));

// Undefined only when the remote has no such branch yet; a remote that cannot be read stops the publish.
let pub;
try { pub = fetchPublished(git, remote, BRANCH); } catch (e) { die(e.message); }
const remoteTree = pub?.tree ?? "";
// Hosts update only when the version changes, so changed code needs a higher version; --force does not bypass this.
const why = versionVerdict({ version, published: pub?.version, sameTree: remoteTree === tree });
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
const parent = pub ? git(["rev-parse", `${pub.ref}^{commit}`]) : undefined;
const commit = git(publishCommitArgs({ tree, parent, sign, message: `release: Chiron marketplace v${version} from ${head.slice(0, 12)}` }));
// No --force: the remote accepts this only while its head is still `parent`.
execFileSync("git", ["push", remote, `${commit}:refs/heads/${BRANCH}`], { cwd: root, stdio: "inherit" });
git(["update-ref", `refs/heads/${BRANCH}`, commit]);
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, githubOutput({ marketplace_sha: commit }));
console.log(`published ${remote}/${BRANCH} at ${commit} on ${parent ? parent.slice(0, 12) : "a new branch"} (tree ${tree.slice(0, 12)}, v${version} from ${head.slice(0, 12)})`);
