// The commit-time version rule, run by `pnpm check` on every push and pull request. A host updates an installed
// plugin only when its version changes, so a change to anything that ends up in the plugin bundle since the previous
// release tag must come with a higher version. scripts/release-version.mjs applies the same rule to the built tree at
// publish time; this check catches it before a tag is ever pushed.
// It also fails when a marketplace catalog entry declares a version other than plugin.json's: hosts read plugin.json
// first and never warn about the mismatch.
// Usage: node scripts/check-version.mjs
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { compareSemver, isSemver } from "./release-version.mjs";

/**
 * Source paths whose content reaches build/marketplace (scripts/release.mjs copies or builds each one). The whole
 * `.claude-plugin` folder is copied into the plugin, catalog included, and esbuild reads tsconfig.json.
 */
export const BUNDLE_INPUTS = [
  "plugin.json", ".claude-plugin", "mcp.json", "LICENSE", "README.md",
  "bin", "src", "skills", "agents", "hooks", "assets", "docs", "marketplace",
  "pnpm-lock.yaml", "tsconfig.json", "scripts/build.mjs", "scripts/release.mjs", "scripts/embed-skills.mjs",
];

/** Catalogs whose plugin entries may carry a version. */
export const CATALOGS = [".claude-plugin/marketplace.json", "marketplace/.claude-plugin/marketplace.json", "marketplace/.agents/plugins/marketplace.json"];

/** The highest semver `v*` tag reachable from HEAD that does not point at HEAD itself, or undefined. */
export function previousTag(git) {
  const head = git(["rev-parse", "HEAD"]);
  const tags = git(["tag", "--merged", "HEAD", "--list", "v*"]).split("\n").filter((t) => isSemver(t.slice(1)));
  const prior = tags.filter((t) => git(["rev-parse", `${t}^{commit}`]) !== head);
  return prior.sort((a, b) => compareSemver(b.slice(1), a.slice(1)))[0];
}

/** Why this commit's version is wrong, or null. `changed` lists bundle inputs that differ from the previous tag. */
export function bumpVerdict({ version, previous, changed }) {
  if (!isSemver(version)) return `v${version} is not a semantic version (MAJOR.MINOR.PATCH)`;
  if (!previous || !changed.length) return null;
  if (!isSemver(previous.version)) return null;
  if (compareSemver(version, previous.version) > 0) return null;
  const files = changed.slice(0, 5).join(", ") + (changed.length > 5 ? `, and ${changed.length - 5} more` : "");
  return `the plugin bundle changed since ${previous.tag} (${files}) but the version is still v${version}; ` +
    `raise it above v${previous.version} with \`pnpm version:set <version>\``;
}

/** Catalog entries for `name` that declare a version other than `version`, as "file: entry version" strings. */
export function catalogMismatches(catalogs, name, version) {
  const out = [];
  for (const [file, json] of Object.entries(catalogs)) {
    for (const e of json?.plugins ?? []) {
      if (e?.name === name && e.version !== undefined && e.version !== version) out.push(`${file}: ${e.version}`);
    }
  }
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const git = (a) => execFileSync("git", a, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const die = (m) => { console.error(`check-version: ${m}`); process.exit(1); };
  const rd = (p) => JSON.parse(readFileSync(join(root, p), "utf8"));
  const { name, version } = rd("plugin.json");

  const catalogs = Object.fromEntries(CATALOGS.filter((f) => existsSync(join(root, f))).map((f) => [f, rd(f)]));
  const bad = catalogMismatches(catalogs, name, version);
  if (bad.length) die(`plugin.json is v${version} but a catalog entry says otherwise (${bad.join("; ")}); run \`pnpm version:set ${version}\``);

  // A shallow clone has no tags to compare with, and passing there would hide the very change this check is for.
  if (git(["rev-parse", "--is-shallow-repository"]) === "true") die("this clone is shallow; fetch full history and tags (actions/checkout: fetch-depth: 0)");
  const tag = previousTag(git);
  let previous;
  if (tag) {
    let v;
    try { v = JSON.parse(git(["show", `${tag}:plugin.json`])).version; } catch { v = undefined; }
    previous = { tag, version: v };
  }
  const changed = tag ? git(["diff", "--name-only", tag, "--", ...BUNDLE_INPUTS]).split("\n").filter(Boolean) : [];
  const why = bumpVerdict({ version, previous, changed });
  if (why) die(why);
  console.log(tag ? `check-version: v${version} (previous release ${tag}, ${changed.length} bundle file(s) changed)` : `check-version: v${version} (no previous release tag)`);
}
