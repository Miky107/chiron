import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain ESM script without types
import { BUNDLE_INPUTS, bumpVerdict, catalogMismatches, previousTag } from "../scripts/check-version.mjs";
// @ts-expect-error plain ESM script without types
import { versionFromTag, withCatalogVersion, withManifestVersion } from "../scripts/set-version.mjs";

describe("the commit-time version rule", () => {
  it("asks for a higher version only when bundle inputs changed since the previous tag", () => {
    const previous = { tag: "v0.2.0", version: "0.2.0" };
    expect(bumpVerdict({ version: "0.2.0", previous: undefined, changed: ["src/a.ts"] })).toBeNull();
    expect(bumpVerdict({ version: "0.2.0", previous, changed: [] })).toBeNull();
    expect(bumpVerdict({ version: "0.2.1", previous, changed: ["src/a.ts"] })).toBeNull();
    expect(bumpVerdict({ version: "0.2.0", previous, changed: ["hooks/hooks.json"] })).toMatch(/changed since v0\.2\.0 \(hooks\/hooks\.json\).*raise it above v0\.2\.0/);
    expect(bumpVerdict({ version: "0.1.9", previous, changed: ["src/a.ts"] })).toMatch(/still v0\.1\.9/);
    expect(bumpVerdict({ version: "0.2", previous, changed: [] })).toMatch(/not a semantic version/);
    const many = ["a", "b", "c", "d", "e", "f", "g"].map((x) => `src/${x}.ts`);
    expect(bumpVerdict({ version: "0.2.0", previous, changed: many })).toContain("and 2 more");
  });

  it("covers what the release copies into the plugin, and not the tests or tooling", () => {
    for (const p of ["src", "skills", "hooks", "bin", "plugin.json", ".claude-plugin", "mcp.json", "scripts/build.mjs"]) expect(BUNDLE_INPUTS).toContain(p);
    for (const p of ["test", "scripts/check-version.mjs", ".github", "CONTRIBUTING.md"]) expect(BUNDLE_INPUTS).not.toContain(p);
  });

  it("covers every file and folder scripts/release.mjs copies into the plugin", () => {
    const release = fs.readFileSync(new URL("../scripts/release.mjs", import.meta.url), "utf8");
    const lists = [...release.matchAll(/for \(const \w+ of (\[[^\]]*\])\)/g)].map((m) => JSON.parse(m[1]!) as string[]);
    const copied = lists.flat();
    expect(copied).toContain(".claude-plugin");
    // server/ and cli/ are esbuild outputs of src/ (and tsconfig.json, which esbuild reads).
    for (const p of copied.filter((x) => x !== "server" && x !== "cli")) expect(BUNDLE_INPUTS, p).toContain(p);
    for (const p of ["src", "tsconfig.json"]) expect(BUNDLE_INPUTS).toContain(p);
  });

  it("flags a catalog entry whose version disagrees with plugin.json", () => {
    const catalogs = {
      "a.json": { plugins: [{ name: "chiron", source: "./x" }] },
      "b.json": { plugins: [{ name: "chiron", version: "0.2.0" }, { name: "other", version: "9.9.9" }] },
      "c.json": { plugins: [{ name: "chiron", version: "0.1.0" }] },
    };
    expect(catalogMismatches(catalogs, "chiron", "0.2.0")).toEqual(["c.json: 0.1.0"]);
  });

  it("finds the highest earlier release tag and skips the one on HEAD", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chiron-chkver-"));
    // A throwaway git config, as in the sync tests: the commits below need an identity and must not touch the user's.
    const cfg = path.join(dir, "gitconfig");
    fs.writeFileSync(cfg, "[user]\n\tname = Test\n\temail = test@example.invalid\n");
    const env = { PATH: process.env["PATH"], HOME: dir, GIT_CONFIG_GLOBAL: cfg, GIT_CONFIG_NOSYSTEM: "1" };
    const repo = path.join(dir, "repo");
    fs.mkdirSync(repo);
    const git = (a: string[]) => execFileSync("git", a, { cwd: repo, env, encoding: "utf8", stdio: "pipe" }).trim();
    const commit = (m: string) => { fs.writeFileSync(path.join(repo, "f"), m); git(["add", "f"]); git(["commit", "--quiet", "-m", m]); };
    git(["init", "--quiet"]);
    commit("one");
    expect(previousTag(git)).toBeUndefined();
    git(["tag", "v0.1.0"]);
    expect(previousTag(git)).toBeUndefined();
    commit("two");
    git(["tag", "v0.10.0"]);
    git(["tag", "not-a-version"]);
    commit("three");
    git(["tag", "v0.9.0"]);
    expect(previousTag(git)).toBe("v0.10.0");
    commit("four");
    expect(previousTag(git)).toBe("v0.10.0");
  });
});

describe("setting the version", () => {
  it("derives it from a tag or a plain version", () => {
    expect(versionFromTag("v0.2.1")).toBe("0.2.1");
    expect(versionFromTag("refs/tags/v1.0.0-rc.1")).toBe("1.0.0-rc.1");
    expect(versionFromTag("0.3.0")).toBe("0.3.0");
    for (const bad of ["main", "v0.2", undefined, ""]) expect(versionFromTag(bad), String(bad)).toBeUndefined();
  });

  it("rewrites only the top-level version and keeps the file's layout", () => {
    const text = '{\n  "name": "chiron",\n  "version": "0.2.0",\n  "extensions": { "x": { "version": "keep" } },\n  "keywords": ["a", "b"]\n}\n';
    expect(withManifestVersion(text, "0.2.1")).toBe(text.replace('"version": "0.2.0"', '"version": "0.2.1"'));
    expect(() => withManifestVersion('{ "name": "x" }', "1.0.0")).toThrow(/no top-level/);
  });

  it("updates catalog entries that already declare a version and adds none", () => {
    const json = { name: "m", plugins: [{ name: "chiron", version: "0.1.0" }, { name: "chiron2" }, { name: "other", version: "1.0.0" }] };
    expect(withCatalogVersion(json, "chiron", "0.2.1").plugins).toEqual([{ name: "chiron", version: "0.2.1" }, { name: "chiron2" }, { name: "other", version: "1.0.0" }]);
    expect(withCatalogVersion({ name: "m", plugins: [{ name: "chiron" }] }, "chiron", "0.2.1").plugins).toEqual([{ name: "chiron" }]);
  });
});
