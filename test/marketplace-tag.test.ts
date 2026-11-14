import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain ESM script without types
import { remoteTag, tagAction, tagName } from "../scripts/marketplace-tag.mjs";

const A = "a".repeat(40), B = "b".repeat(40);

describe("the marketplace release tag", () => {
  it("is created once, kept when it names the same commit, and never moved", () => {
    expect(tagName("0.3.2")).toBe("marketplace-v0.3.2");
    expect(tagAction({ version: "0.3.2", sha: A, existing: undefined })).toBe("create");
    expect(tagAction({ version: "0.3.2", sha: A, existing: A })).toBe("keep");
    expect(String(tagAction({ version: "0.3.2", sha: A, existing: B }))).toMatch(/already names b+, not a+; published tags are never moved/);
    expect(tagAction({ version: "v0.3.2", sha: A, existing: undefined })).toBeInstanceOf(Error);
    expect(tagAction({ version: "0.3.2", sha: "abc", existing: undefined })).toBeInstanceOf(Error);
  });

  it("reads the commit a remote tag names, peeling an annotated tag", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chiron-mtag-"));
    // A throwaway git config, as in the release-version tests: the commit and tag need an identity and must not touch the user's.
    const cfg = path.join(dir, "gitconfig");
    fs.writeFileSync(cfg, "[user]\n\tname = Test\n\temail = test@example.invalid");
    const env = { PATH: process.env["PATH"], HOME: dir, GIT_CONFIG_GLOBAL: cfg, GIT_CONFIG_NOSYSTEM: "1" };
    const git = (a: string[], input?: string) => execFileSync("git", a, { cwd: dir, env, encoding: "utf8", input, stdio: "pipe" }).trim();
    git(["init", "--quiet"]);
    const commit = git(["commit-tree", git(["write-tree"]), "-m", "m"]);
    git(["update-ref", "refs/tags/marketplace-v1.0.0", commit]);
    // An annotated tag object, written with mktag (never signed), so ls-remote lists it and its peeled commit.
    const tag = git(["mktag"], `object ${commit}\ntype commit\ntag marketplace-v1.0.1\ntagger Test <test@example.invalid> 0 +0000\n\nm\n`);
    git(["update-ref", "refs/tags/marketplace-v1.0.1", tag]);
    expect(remoteTag(git, dir, "marketplace-v1.0.0")).toBe(commit);
    expect(remoteTag(git, dir, "marketplace-v1.0.1")).toBe(commit);
    expect(remoteTag(git, dir, "marketplace-v9.9.9")).toBeUndefined();
  });
});
