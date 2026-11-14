import { describe, expect, it } from "vitest";
// @ts-expect-error: a plain .mjs build script without type declarations
import { TARGETS, bunArgs, hostPlatform, selectPlatforms, sha256sums } from "../scripts/compile.mjs";
import { isStandalone, pluginRootOf, selfArgs } from "../src/core/self.js";

describe("compile helpers", () => {
  it("builds the four release platforms, the host's, or the listed ones, and rejects an unknown one", () => {
    expect(selectPlatforms([])).toEqual(["darwin-arm64", "darwin-x64", "linux-x64", "linux-arm64"]);
    expect(selectPlatforms(["--host"], "linux-arm64")).toEqual(["linux-arm64"]);
    expect(selectPlatforms(["--only", "darwin-x64,linux-x64"])).toEqual(["darwin-x64", "linux-x64"]);
    expect(() => selectPlatforms(["--only", "win32-x64"])).toThrow(/no compile target for win32-x64/);
    expect(hostPlatform("darwin", "arm64")).toBe("darwin-arm64");
    expect(hostPlatform("linux", "x64")).toBe("linux-x64");
  });

  it("uses the baseline runtime on x64 and stamps the version", () => {
    expect(TARGETS["linux-x64"]).toBe("bun-linux-x64-baseline");
    expect(bunArgs({ target: "bun-linux-arm64", version: "1.2.3", outfile: "o" }))
      .toEqual(["build", "--compile", "--target=bun-linux-arm64", "--define", '__CHIRON_VERSION__="1.2.3"', "src/cli.ts", "--outfile", "o"]);
  });

  it("writes SHA256SUMS sorted by name, in the format sha256sum -c reads", () => {
    const text = sha256sums({ b: Buffer.from("b"), a: Buffer.from("") });
    expect(text).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855  a\n"
      + "3e23e8160039594a33894f6564e1b1348bbd7a0088d42c4acb73eeaed59c009d  b\n");
  });
});

describe("self", () => {
  const bun = "file:///$bunfs/root/chiron";
  it("tells a standalone binary from bundled JavaScript", () => {
    expect(isStandalone(bun)).toBe(true);
    expect(isStandalone("file:///p/cli/chiron.js")).toBe(false);
  });
  it("restarts itself with the entry script only under Node", () => {
    expect(selfArgs(["hook"], true, "/$bunfs/root/chiron")).toEqual(["hook"]);
    expect(selfArgs(["hook"], false, "/p/cli/chiron.js")).toEqual(["/p/cli/chiron.js", "hook"]);
  });
  it("finds the plugin root from the launcher, else next to the bundle, never inside $bunfs", () => {
    expect(pluginRootOf(bun, { CHIRON_PLUGIN_ROOT: "/plug" })).toBe("/plug");
    expect(pluginRootOf(bun, {})).toBeUndefined();
    expect(pluginRootOf("file:///p/cli/chiron.js", {})).toBe("/p");
  });
});
