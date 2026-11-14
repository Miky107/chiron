import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain ESM script without types
import { compareSemver, fetchPublished, isSemver, publishedVersion, treeOf, versionVerdict } from "../scripts/release-version.mjs";

describe("the release version rule", () => {
  it("orders versions by semver precedence, prereleases below their release", () => {
    const order = ["0.1.0", "0.1.1", "0.2.0-alpha", "0.2.0-alpha.1", "0.2.0-alpha.beta", "0.2.0-beta.2", "0.2.0-beta.11", "0.2.0-rc.1", "0.2.0", "0.10.0", "1.0.0"];
    for (let i = 1; i < order.length; i++) {
      expect(compareSemver(order[i - 1], order[i]), `${order[i - 1]} < ${order[i]}`).toBeLessThan(0);
      expect(compareSemver(order[i], order[i - 1])).toBeGreaterThan(0);
    }
    expect(compareSemver("1.2.3+build.5", "1.2.3")).toBe(0);
    for (const v of ["0.2.0", "1.0.0-rc.1", "1.0.0+sha.abc"]) expect(isSemver(v), v).toBe(true);
    for (const v of ["0.2", "v0.2.0", "01.0.0", "1.0.0-", ""]) expect(isSemver(v), v).toBe(false);
  });

  it("refuses to publish changed code under the published version or a lower one", () => {
    expect(versionVerdict({ version: "0.2.0", published: "0.1.0", sameTree: false })).toBeNull();
    expect(versionVerdict({ version: "0.1.0", published: undefined, sameTree: false })).toBeNull();
    expect(versionVerdict({ version: "0.1.0", published: "0.1.0", sameTree: true })).toBeNull();
    expect(versionVerdict({ version: "0.1.0", published: "0.1.0", sameTree: false })).toMatch(/already published.*package\.json, plugin\.json and \.claude-plugin\/plugin\.json/);
    expect(versionVerdict({ version: "0.1.0", published: "0.2.0", sameTree: false })).toMatch(/lower than the published v0\.2\.0/);
    expect(versionVerdict({ version: "0.2", published: "0.1.0", sameTree: false })).toMatch(/not a semantic version/);
  });

  it("reads the published version and tree from a marketplace ref", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chiron-relver-"));
    const git = (a: string[], env: Record<string, string> = {}) => execFileSync("git", a, { cwd: dir, env: { ...process.env, ...env }, encoding: "utf8", stdio: "pipe" }).trim();
    git(["init", "--quiet"]);
    const work = path.join(dir, "build");
    fs.mkdirSync(path.join(work, "plugins", "chiron", ".claude-plugin"), { recursive: true });
    fs.writeFileSync(path.join(work, "plugins", "chiron", ".claude-plugin", "plugin.json"), JSON.stringify({ name: "chiron", version: "0.3.1" }));
    const tree = treeOf(git, work);
    expect(tree).toMatch(/^[0-9a-f]{40}$/);
    expect(treeOf(git, work)).toBe(tree);
    expect(git(["status", "--porcelain"])).toBe("?? build/");
    expect(publishedVersion(git, tree)).toBe("0.3.1");
    expect(publishedVersion(git, "refs/heads/none")).toBeUndefined();
  });

  it("reads nothing published only when the remote says so, and fails on a remote it cannot read", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chiron-relpub-"));
    // A throwaway git config, as in the sync tests: the commit below needs an identity and must not touch the user's.
    const cfg = path.join(dir, "gitconfig");
    fs.writeFileSync(cfg, "[user]\n\tname = Test\n\temail = test@example.invalid\n");
    const base = { PATH: process.env["PATH"], HOME: dir, GIT_CONFIG_GLOBAL: cfg, GIT_CONFIG_NOSYSTEM: "1" };
    const run = (cwd: string) => (a: string[], env: Record<string, string> = {}) => execFileSync("git", a, { cwd, env: { ...base, ...env }, encoding: "utf8", stdio: "pipe" }).trim();
    const bare = path.join(dir, "remote.git"), local = path.join(dir, "local");
    fs.mkdirSync(local);
    run(dir)(["init", "--quiet", "--bare", bare]);
    const git = run(local);
    git(["init", "--quiet"]);
    git(["remote", "add", "origin", bare]);
    git(["remote", "add", "gone", path.join(dir, "missing.git")]);
    expect(fetchPublished(git, "origin")).toBeUndefined();
    expect(() => fetchPublished(git, "gone")).toThrow(/cannot read gone\/marketplace/);

    const work = path.join(dir, "build");
    fs.mkdirSync(path.join(work, "plugins", "chiron", ".claude-plugin"), { recursive: true });
    fs.writeFileSync(path.join(work, "plugins", "chiron", ".claude-plugin", "plugin.json"), JSON.stringify({ name: "chiron", version: "0.4.0" }));
    const tree = treeOf(git, work);
    const commit = git(["commit-tree", tree, "-m", "m"]);
    git(["push", "--quiet", "origin", `${commit}:refs/heads/marketplace`]);
    expect(fetchPublished(git, "origin")).toEqual({ ref: "refs/remotes/origin/marketplace", tree, version: "0.4.0" });
  });
});

describe("the release record", async () => {
  // @ts-expect-error plain ESM script without types
  const { releaseRecord, sha256 } = await import("../scripts/release-manifest.mjs");
  const ids = { gitSha: "a".repeat(40), marketplaceSha: "b".repeat(40), marketplaceTree: "c".repeat(40) };
  const sum = sha256(Buffer.from("plugin"));

  it("pins the source, the published commit and every asset by sha256", () => {
    expect(sum).toMatch(/^[0-9a-f]{64}$/);
    expect(releaseRecord({ name: "chiron", version: "0.2.0", ...ids, assets: { any: { file: "chiron-0.2.0.tar.gz", sha256: sum } } })).toEqual({
      schema: 1, name: "chiron", version: "0.2.0", git_sha: ids.gitSha, marketplace_sha: ids.marketplaceSha, marketplace_tree: ids.marketplaceTree,
      assets: { any: sum }, files: { any: "chiron-0.2.0.tar.gz" },
    });
  });

  it("refuses a record an installer could not pin", () => {
    const ok = { name: "chiron", version: "0.2.0", ...ids, assets: { any: { file: "f", sha256: sum } } };
    expect(() => releaseRecord({ ...ok, version: "0.2" })).toThrow(/semantic version/);
    expect(() => releaseRecord({ ...ok, marketplaceSha: "abc" })).toThrow(/marketplace_sha/);
    expect(() => releaseRecord({ ...ok, gitSha: undefined })).toThrow(/git_sha/);
    expect(() => releaseRecord({ ...ok, assets: { any: { file: "f", sha256: "x" } } })).toThrow(/sha256/);
  });
});
