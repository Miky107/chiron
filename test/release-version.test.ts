import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain ESM script without types
import { compareSemver, isSemver, publishedVersion, treeOf, versionVerdict } from "../scripts/release-version.mjs";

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
});
