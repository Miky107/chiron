import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";

// bin/chiron's runtime choice, run for real under /bin/sh in throwaway plugin folders. `curl` is a fake that serves a
// fake release from a folder (or fails, to play offline) and logs every call; `node` is on PATH only when a test says.

const VERSION = "9.8.7";
const BASE = "https://release.test/v9.8.7";
const PLAT = `${process.platform}-${process.arch === "x64" ? "x64" : "arm64"}`;
const ASSET = `chiron-${PLAT}`;
const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), `chiron-launch-${p}-`));
/** CHIRON_TEST_SH=/bin/dash runs the launcher under another POSIX shell (Linux hosts start it with dash). */
const SH = process.env["CHIRON_TEST_SH"] ?? "/bin/sh";
const lines = (s: string) => s.trim().split("\n").filter(Boolean);

const FAKE_BINARY = '#!/bin/sh\necho "binary root=$CHIRON_PLUGIN_ROOT args=$*"\n';
const FAKE_CURL = `#!/bin/sh
echo "$*" >>"$FAKE_LOG"
[ -z "$FAKE_OFFLINE" ] || exit 7
while [ $# -gt 1 ]; do [ "$1" = -o ] && out=$2; shift; done
name=\${1#${BASE}/}
[ -f "$FAKE_RELEASE/$name" ] || exit 22
cp "$FAKE_RELEASE/$name" "$out"
`;
/** gh serves the same fake release (as for a logged-in user of a private repository) unless FAKE_GH_FAIL is set. */
const FAKE_GH = `#!/bin/sh
echo "$*" >>"$FAKE_GH_LOG"
[ -z "$FAKE_GH_FAIL" ] || exit 1
while [ $# -gt 0 ]; do case $1 in -D) dir=$2; shift ;; -p) files="$files $2"; shift ;; esac; shift; done
for f in $files; do cp "$FAKE_RELEASE/$f" "$dir/$f" || exit 1; done
`;
/** System tools the launcher may call; everything else (node in particular) is absent unless added. */
const TOOLS = ["uname", "sed", "head", "awk", "mkdir", "mktemp", "rm", "mv", "chmod", "gzip", "find", "shasum", "sha256sum", "cp", "ls", "perl"];

function release(binary = FAKE_BINARY, sums?: (s: Record<string, string>) => Record<string, string>) {
  const dir = tmp("release");
  const gz = gzipSync(Buffer.from(binary));
  fs.writeFileSync(path.join(dir, ASSET), binary);
  fs.writeFileSync(path.join(dir, `${ASSET}.gz`), gz);
  const listed = (sums ?? ((s) => s))({ [ASSET]: sha(binary), [`${ASSET}.gz`]: sha(gz) });
  fs.writeFileSync(path.join(dir, "SHA256SUMS"), Object.entries(listed).map(([f, s]) => `${s}  ${f}\n`).join(""));
  return dir;
}

function plugin({ source = false } = {}) {
  const root = tmp("root");
  fs.mkdirSync(path.join(root, "bin"));
  fs.copyFileSync("bin/chiron", path.join(root, "bin", "chiron"));
  fs.writeFileSync(path.join(root, "plugin.json"), JSON.stringify({ name: "chiron", version: VERSION }, null, 2));
  for (const [dir, label] of [["cli", "node-cli"], ["server", "node-server"]] as const) {
    fs.mkdirSync(path.join(root, dir));
    fs.writeFileSync(path.join(root, dir, dir === "cli" ? "chiron.js" : "main.js"), `console.log(${JSON.stringify(label)}, process.argv.slice(2).join(" "));\n`);
  }
  if (source) fs.mkdirSync(path.join(root, "src")), fs.writeFileSync(path.join(root, "src", "cli.ts"), "");
  return root;
}

function toolsDir(withNode: boolean) {
  const dir = tmp("tools");
  for (const t of TOOLS) {
    const found = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"].map((d) => path.join(d, t)).find((p) => fs.existsSync(p));
    if (found) fs.symlinkSync(found, path.join(dir, t));
  }
  if (withNode) fs.symlinkSync(process.execPath, path.join(dir, "node"));
  fs.writeFileSync(path.join(dir, "curl"), FAKE_CURL, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, "gh"), FAKE_GH, { mode: 0o755 });
  return dir;
}

interface Run { status: number | null; stdout: string; stderr: string; curls: string[]; ghs: string[] }
function launch(root: string, args: string[], o: { data: string; rel?: string; node?: boolean; offline?: boolean; env?: Record<string, string> }): Run {
  const log = path.join(o.data, "curl.log"), ghLog = path.join(o.data, "gh.log");
  const read = (f: string) => (fs.existsSync(f) ? lines(fs.readFileSync(f, "utf8")) : []);
  const env = {
    PATH: toolsDir(o.node ?? false), HOME: o.data, CLAUDE_PLUGIN_DATA: o.data, CHIRON_RELEASE_URL: BASE,
    FAKE_LOG: log, FAKE_GH_LOG: ghLog, FAKE_RELEASE: o.rel ?? "", FAKE_OFFLINE: o.offline ? "1" : "", ...o.env,
  };
  fs.rmSync(log, { force: true }), fs.rmSync(ghLog, { force: true });
  const r = spawnSync(SH, [path.join(root, "bin", "chiron"), ...args], { env, encoding: "utf8" });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, curls: read(log), ghs: read(ghLog) };
}

const cached = (data: string) => path.join(data, "bin", VERSION);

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
