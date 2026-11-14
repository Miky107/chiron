import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { ASSET, BASE, FAKE_BINARY, VERSION, cached, launch, lines, plugin, release, sha, tmp } from "./helpers/launcher.js";

// bin/chiron's runtime choice; the fixtures (fake release, curl, gh and plugin folders) are in helpers/launcher.ts.

describe("bin/chiron runtime choice", () => {
  it("cold start downloads, verifies and runs the binary without Node; warm start runs it without downloading", () => {
    const root = plugin(), data = tmp("data"), rel = release();
    const cold = launch(root, ["--version"], { data, rel });
    expect(cold.status, cold.stderr).toBe(0);
    expect(cold.stdout.trim()).toBe(`binary root=${root} args=--version`);
    expect(cold.curls.map((c) => c.split(" ").at(-1))).toEqual([`${BASE}/SHA256SUMS`, `${BASE}/${ASSET}.gz`]);
    expect(fs.readdirSync(cached(data)).sort()).toEqual([".verified", "SHA256SUMS", "chiron"]);
    expect(sha(fs.readFileSync(path.join(cached(data), "chiron")))).toBe(sha(FAKE_BINARY));

    const warm = launch(root, ["mcp", "--x"], { data, rel });
    expect(warm.stdout.trim()).toBe(`binary root=${root} args=mcp --x`);
    expect(warm.curls).toEqual([]);
  });

  it("a hook uses a cached binary but never downloads one", () => {
    const root = plugin(), data = tmp("data"), rel = release();
    const none = launch(root, ["hook", "session-start"], { data, rel });
    expect(none.status).toBe(0);
    expect(none.curls).toEqual([]);
    expect(lines(none.stderr)).toHaveLength(1);
    expect(JSON.parse(none.stdout).systemMessage).toMatch(/^chiron: the v9\.8\.7 binary is not downloaded yet .*node is not on PATH/);
    expect(launch(root, ["hook", "session-start"], { data, rel, node: true }).stdout.trim()).toBe("node-cli hook session-start");

    launch(root, ["--version"], { data, rel });
    const warm = launch(root, ["hook", "session-start"], { data, rel });
    expect(warm.stdout.trim()).toBe(`binary root=${root} args=hook session-start`);
    expect(warm.curls).toEqual([]);
  });

  it("refuses a download whose checksum does not match: Node runs instead, or one stderr line without it", () => {
    const root = plugin(), data = tmp("data");
    const rel = release(FAKE_BINARY, (s) => ({ ...s, [`${ASSET}.gz`]: "0".repeat(64) }));
    const withNode = launch(root, ["mcp", "--y"], { data, rel, node: true });
    expect(withNode.status).toBe(0);
    expect(withNode.stdout.trim()).toBe("node-server --y");
    expect(fs.existsSync(path.join(cached(data), "chiron"))).toBe(false);

    const bare = launch(root, ["mcp"], { data, rel });
    expect(bare.status).toBe(1);
    expect(bare.stdout).toBe("");
    expect(lines(bare.stderr)).toHaveLength(1);
    expect(bare.stderr).toMatch(/^chiron: the downloaded chiron-\S+ does not match the release SHA256SUMS; not installed; Node\.js 22/);
    expect(fs.readdirSync(cached(data))).toEqual([]);
  });

  it("checks the unpacked binary too, and a release that does not list the asset", () => {
    const root = plugin(), data = tmp("data");
    const wrongRaw = launch(root, ["--version"], { data, rel: release(FAKE_BINARY, (s) => ({ ...s, [ASSET]: "f".repeat(64) })) });
    expect(wrongRaw.status).toBe(1);
    expect(wrongRaw.stderr).toMatch(/does not match the release SHA256SUMS/);
    const unlisted = launch(root, ["--version"], { data, rel: release(FAKE_BINARY, () => ({})) });
    expect(unlisted.status).toBe(1);
    expect(unlisted.stderr).toMatch(/does not match the release SHA256SUMS/);
  });

  it("offline: Node runs instead, or one stderr line naming both causes", () => {
    const root = plugin(), data = tmp("data");
    expect(launch(root, ["--version"], { data, offline: true, node: true }).stdout.trim()).toBe("node-cli --version");
    const bare = launch(root, ["--version"], { data, offline: true });
    expect(bare.status).toBe(1);
    expect(lines(bare.stderr)).toEqual([
      `chiron: cannot download ${BASE}/SHA256SUMS: offline, or the server is unreachable; Node.js 22 or newer is required and node is not on PATH (install it from nodejs.org)`,
    ]);
  });

  it("names a release file the server does not have, which an offline machine cannot tell apart", () => {
    const root = plugin(), data = tmp("data"), rel = release();
    fs.rmSync(path.join(rel, `${ASSET}.gz`));
    const r = launch(root, ["--version"], { data, rel });
    expect(r.status).toBe(1);
    expect(lines(r.stderr)).toEqual([
      `chiron: cannot download ${BASE}/${ASSET}.gz: the release has no such file (not published yet, or the repository is private); Node.js 22 or newer is required and node is not on PATH (install it from nodejs.org)`,
    ]);
    expect(fs.readdirSync(cached(data))).toEqual([]);
  });

  it("gets a private repository's release through a logged-in gh when the public URL has nothing", () => {
    const root = plugin(), data = tmp("data"), rel = release();
    const r = launch(root, ["mcp"], { data, rel, env: { CHIRON_RELEASE_URL: "" } });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.trim()).toBe(`binary root=${root} args=mcp`);
    expect(r.curls).toEqual([expect.stringContaining(`https://github.com/miguelcsx/chiron/releases/download/v${VERSION}/SHA256SUMS`)]);
    expect(r.ghs).toEqual([`release download v${VERSION} -R miguelcsx/chiron -D ${r.ghs[0]?.split(" ")[6]} --clobber -p SHA256SUMS -p ${ASSET}.gz`]);
    expect(r.ghs[0]?.split(" ")[6]).toMatch(new RegExp(`^${cached(data)}/\\.download\\.`));
    expect(fs.readdirSync(cached(data)).sort()).toEqual([".verified", "SHA256SUMS", "chiron"]);

    const failed = launch(root, ["--version"], { data: tmp("data"), rel, env: { CHIRON_RELEASE_URL: "", FAKE_GH_FAIL: "1" } });
    expect(failed.status).toBe(1);
    expect(lines(failed.stderr)).toHaveLength(1);
    expect(failed.stderr).toMatch(/no such file .*; gh release download v9\.8\.7 -R miguelcsx\/chiron failed too \(run gh auth login\); Node\.js 22/);
  });

  it("never asks gh for a mirror's files", () => {
    const r = launch(plugin(), ["--version"], { data: tmp("data"), offline: true });
    expect(r.curls).toHaveLength(1);
    expect(r.ghs).toEqual([]);
  });

  it("a Bash-tool run, which gets no CLAUDE_PLUGIN_DATA, reuses the host's data folder for an installed plugin", () => {
    const plugins = tmp("plugins"), home = tmp("home"), rel = release();
    const root = path.join(plugins, "cache", "m.x", "chiron", VERSION);
    fs.mkdirSync(path.dirname(root), { recursive: true });
    fs.renameSync(plugin(), root);
    const hostData = path.join(plugins, "data", "chiron-m-x");
    fs.mkdirSync(hostData, { recursive: true });
    const r = launch(root, ["--version"], { data: home, rel, env: { CLAUDE_PLUGIN_DATA: "" } });
    expect(r.status, r.stderr).toBe(0);
    expect(fs.readdirSync(path.join(hostData, "bin"))).toEqual([VERSION]);
    expect(fs.existsSync(path.join(home, ".cache", "chiron"))).toBe(false);

    fs.rmSync(hostData, { recursive: true });
    launch(root, ["--version"], { data: home, rel, env: { CLAUDE_PLUGIN_DATA: "" } });
    expect(fs.readdirSync(path.join(home, ".cache", "chiron", "bin"))).toEqual([VERSION]);
  });

  it("replaces a cached binary that changed after it was verified", () => {
    const root = plugin(), data = tmp("data"), rel = release();
    launch(root, ["--version"], { data, rel });
    const bin = path.join(cached(data), "chiron");
    fs.writeFileSync(bin, "#!/bin/sh\necho tampered\n");
    const later = new Date(Date.now() + 60_000);
    fs.utimesSync(bin, later, later);
    const r = launch(root, ["--version"], { data, rel });
    expect(r.stdout.trim()).toBe(`binary root=${root} args=--version`);
    expect(r.curls).toHaveLength(2);
  });

  it("keeps only the current version's binary after a download", () => {
    const root = plugin(), data = tmp("data");
    fs.mkdirSync(path.join(data, "bin", "0.0.1"), { recursive: true });
    fs.writeFileSync(path.join(data, "bin", "0.0.1", "chiron"), "old");
    launch(root, ["--version"], { data, rel: release() });
    expect(fs.readdirSync(path.join(data, "bin"))).toEqual([VERSION]);
  });

  it("removes what a killed download left, but not a download still running", () => {
    const root = plugin(), data = tmp("data");
    const dead = path.join(cached(data), ".download.dead"), live = path.join(cached(data), ".download.live");
    for (const d of [dead, live]) fs.mkdirSync(d, { recursive: true }), fs.writeFileSync(path.join(d, `${ASSET}.gz`), "partial");
    const hourAgo = new Date(Date.now() - 3600_000);
    fs.utimesSync(dead, hourAgo, hourAgo);
    launch(root, ["--version"], { data, rel: release() });
    expect(fs.readdirSync(cached(data)).sort()).toEqual([".download.live", ".verified", "SHA256SUMS", "chiron"]);
  });

  it("a source checkout runs only Node and never downloads", () => {
    const root = plugin({ source: true }), data = tmp("data"), rel = release();
    expect(launch(root, ["--version"], { data, rel, node: true }).stdout.trim()).toBe("node-cli --version");
    const bare = launch(root, ["--version"], { data, rel });
    expect(bare.curls).toEqual([]);
    expect(lines(bare.stderr)).toEqual(["chiron: Node.js 22 or newer is required and node is not on PATH (install it from nodejs.org)"]);
  });

  it("CHIRON_RUNTIME picks one runtime and rejects anything else in one line", () => {
    const root = plugin(), data = tmp("data"), rel = release();
    expect(launch(root, ["--version"], { data, rel, node: true, env: { CHIRON_RUNTIME: "node" } }).curls).toEqual([]);
    const binOnly = launch(root, ["--version"], { data, offline: true, node: true, env: { CHIRON_RUNTIME: "binary" } });
    expect(binOnly.status).toBe(1);
    expect(binOnly.stderr).toMatch(/^chiron: cannot download \S+: offline, or the server is unreachable\n$/);
    const odd = launch(root, ["hook", "session-start"], { data, rel, env: { CHIRON_RUNTIME: "python" } });
    expect(odd.status).toBe(0);
    expect(JSON.parse(odd.stdout)).toEqual({ systemMessage: "chiron: CHIRON_RUNTIME must be binary or node (got 'python')" });
  });
});
