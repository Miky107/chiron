// Publishes the immutable tag `marketplace-v<version>` on the marketplace branch commit of a release, so a consumer can
// pin one release (`extraKnownMarketplaces` with `"ref": "marketplace-v<version>"`) while the branch moves on. The tag
// is created once and never moved: a tag that already names the same commit is kept, one that names another commit
// stops the release (that version was published from different code). Lightweight, like a branch head: the commit
// it names is what a host checks out.
// Usage: node scripts/marketplace-tag.mjs --marketplace-sha <commit> [--remote <name>] [--version <version>]
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isSemver } from "./release-version.mjs";

export const tagName = (version) => `marketplace-v${version}`;

/** What to do with the tag (pure): "create", "keep", or an Error naming why the release must stop. */
export function tagAction({ version, sha, existing }) {
  if (!isSemver(version)) return new Error(`v${version} is not a semantic version`);
  if (!/^[0-9a-f]{40}$/.test(sha ?? "")) return new Error(`the marketplace commit must be a full commit id (got ${sha ?? "nothing"})`);
  if (existing === undefined) return "create";
  if (existing === sha) return "keep";
  return new Error(`${tagName(version)} already names ${existing}, not ${sha}; published tags are never moved, so raise the version`);
}

/** The commit `refs/tags/<name>` names on `remote` (peeled), or undefined when there is no such tag. */
export function remoteTag(git, remote, name) {
  const out = git(["ls-remote", "--tags", remote, `refs/tags/${name}`, `refs/tags/${name}^{}`]);
  const rows = out.split("\n").filter(Boolean).map((l) => l.split("\t"));
  return (rows.find(([, ref]) => ref.endsWith("^{}")) ?? rows[0])?.[0];
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const args = process.argv.slice(2);
  const arg = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
  const git = (a) => execFileSync("git", a, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const remote = arg("--remote", "origin");
  const version = arg("--version", JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version);
  const sha = arg("--marketplace-sha");
  const name = tagName(version);
  const action = tagAction({ version, sha, existing: remoteTag(git, remote, name) });
  if (action instanceof Error) { console.error(`marketplace-tag: ${action.message}`); process.exit(1); }
  // No --force: the remote refuses to replace a tag that appeared meanwhile.
  if (action === "create") execFileSync("git", ["push", remote, `${sha}:refs/tags/${name}`], { cwd: root, stdio: "inherit" });
  console.log(`marketplace-tag: ${name} ${action === "create" ? "created at" : "already names"} ${sha}`);
}
