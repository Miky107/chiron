// Writes one version into every manifest that carries it, so they cannot drift: package.json, plugin.json,
// .claude-plugin/plugin.json, and any catalog entry that declares a version. Accepts the tag form too, so a release
// can derive the version from its tag.
// Usage: pnpm version:set <MAJOR.MINOR.PATCH | vMAJOR.MINOR.PATCH>   (no argument: GITHUB_REF_NAME, when it is a tag)
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CATALOGS } from "./check-version.mjs";
import { isSemver } from "./release-version.mjs";

export const MANIFESTS = ["package.json", "plugin.json", ".claude-plugin/plugin.json"];

/** `v1.2.3` or `1.2.3` to `1.2.3`; undefined when it is not a semantic version. */
export function versionFromTag(ref) {
  const v = String(ref ?? "").replace(/^refs\/tags\//, "").replace(/^v/, "");
  return isSemver(v) ? v : undefined;
}

/** `text` with the first top-level `"version": "…"` replaced, keeping every other byte as it was. */
export function withManifestVersion(text, version) {
  const re = /^( {2}"version":\s*")[^"]*(")/m;
  if (!re.test(text)) throw new Error("no top-level \"version\" field");
  return text.replace(re, `$1${version}$2`);
}

/** A catalog with the version of every entry named `name` that already declares one set to `version`. */
export function withCatalogVersion(json, name, version) {
  return { ...json, plugins: (json.plugins ?? []).map((e) => (e?.name === name && e.version !== undefined ? { ...e, version } : e)) };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const arg = process.argv[2] ?? process.env.GITHUB_REF_NAME;
  const version = versionFromTag(arg);
  if (!version) { console.error(`set-version: ${arg ?? "(none)"} is not a semantic version; pass MAJOR.MINOR.PATCH or vMAJOR.MINOR.PATCH`); process.exit(1); }
  for (const f of MANIFESTS) writeFileSync(join(root, f), withManifestVersion(readFileSync(join(root, f), "utf8"), version));
  const { name } = JSON.parse(readFileSync(join(root, "plugin.json"), "utf8"));
  for (const f of CATALOGS.filter((c) => existsSync(join(root, c)))) {
    const before = readFileSync(join(root, f), "utf8");
    const json = JSON.parse(before);
    const after = withCatalogVersion(json, name, version);
    if (JSON.stringify(after) !== JSON.stringify(json)) writeFileSync(join(root, f), JSON.stringify(after, null, 2) + "\n");
  }
  console.log(`set-version: ${MANIFESTS.join(", ")} now at ${version}`);
}
