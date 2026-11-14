import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { gzipSync } from "node:zlib";

// bin/chiron's runtime choice, run for real under /bin/sh in throwaway plugin folders. `curl` is a fake that serves a
// fake release from a folder (or fails, to play offline) and logs every call; `node` is on PATH only when a test says.

export const VERSION = "9.8.7";
export const BASE = "https://release.test/v9.8.7";
export const PLAT = `${process.platform}-${process.arch === "x64" ? "x64" : "arm64"}`;
export const ASSET = `chiron-${PLAT}`;
export const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
export const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), `chiron-launch-${p}-`));
/** CHIRON_TEST_SH=/bin/dash runs the launcher under another POSIX shell (Linux hosts start it with dash). */
export const SH = process.env["CHIRON_TEST_SH"] ?? "/bin/sh";
export const lines = (s: string) => s.trim().split("\n").filter(Boolean);

export const FAKE_BINARY = '#!/bin/sh\necho "binary root=$CHIRON_PLUGIN_ROOT args=$*"\n';
export const FAKE_CURL = `#!/bin/sh
echo "$*" >>"$FAKE_LOG"
[ -z "$FAKE_OFFLINE" ] || exit 7
[ -z "$FAKE_DELAY" ] || sleep "$FAKE_DELAY"
# Like curl 8.7 (macOS): an HTTP error status over HTTP/2 exits 56, the code of a broken connection.
case " $* " in *" --http1.1 "*) missing=22 ;; *) missing=56 ;; esac
while [ $# -gt 1 ]; do [ "$1" = -o ] && out=$2; shift; done
name=\${1#${BASE}/}
[ -f "$FAKE_RELEASE/$name" ] || exit $missing
cp "$FAKE_RELEASE/$name" "$out"
`;
/** gh serves the same fake release (as for a logged-in user of a private repository) unless FAKE_GH_FAIL is set. */
export const FAKE_GH = `#!/bin/sh
echo "$*" >>"$FAKE_GH_LOG"
[ -z "$FAKE_GH_FAIL" ] || exit 1
while [ $# -gt 0 ]; do case $1 in -D) dir=$2; shift ;; -p) files="$files $2"; shift ;; esac; shift; done
for f in $files; do cp "$FAKE_RELEASE/$f" "$dir/$f" || exit 1; done
`;
/** System tools the launcher may call; everything else (node in particular) is absent unless added. */
export const TOOLS = ["uname", "sed", "head", "awk", "mkdir", "mktemp", "rm", "mv", "chmod", "gzip", "find", "shasum", "sha256sum", "cp", "ls", "perl", "cat", "sleep"];

export function release(binary = FAKE_BINARY, sums?: (s: Record<string, string>) => Record<string, string>) {
  const dir = tmp("release");
  const gz = gzipSync(Buffer.from(binary));
  fs.writeFileSync(path.join(dir, ASSET), binary);
  fs.writeFileSync(path.join(dir, `${ASSET}.gz`), gz);
  const listed = (sums ?? ((s) => s))({ [ASSET]: sha(binary), [`${ASSET}.gz`]: sha(gz) });
  fs.writeFileSync(path.join(dir, "SHA256SUMS"), Object.entries(listed).map(([f, s]) => `${s}  ${f}\n`).join(""));
  return dir;
}

/** What the build writes to server/initialize.txt: the protocol versions (newest first), then the rest of the answer. */
export const INITIALIZE = '2025-11-25 2025-06-18 2024-11-05\n"capabilities":{"tools":{"listChanged":true}},"serverInfo":{"name":"chiron","version":"9.8.7"}\n';
/** What the build writes to server/tools.json: the stdio server's tools/list result. */
export const TOOLS_LIST = '{"tools":[{"name":"chiron_static","inputSchema":{"type":"object"}}]}\n';
export function plugin({ source = false, initialize = true, tools = true } = {}) {
  const root = tmp("root");
  fs.mkdirSync(path.join(root, "bin"));
  fs.copyFileSync("bin/chiron", path.join(root, "bin", "chiron"));
  fs.writeFileSync(path.join(root, "plugin.json"), JSON.stringify({ name: "chiron", version: VERSION }, null, 2));
  for (const [dir, label] of [["cli", "node-cli"], ["server", "node-server"]] as const) {
    fs.mkdirSync(path.join(root, dir));
    fs.writeFileSync(path.join(root, dir, dir === "cli" ? "chiron.js" : "main.js"), `console.log(${JSON.stringify(label)}, process.argv.slice(2).join(" "));\n`);
  }
  if (initialize) fs.writeFileSync(path.join(root, "server", "initialize.txt"), INITIALIZE);
  if (tools) fs.writeFileSync(path.join(root, "server", "tools.json"), TOOLS_LIST);
  if (source) fs.mkdirSync(path.join(root, "src")), fs.writeFileSync(path.join(root, "src", "cli.ts"), "");
  return root;
}

export function toolsDir(withNode: boolean) {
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

export interface Run { status: number | null; stdout: string; stderr: string; curls: string[]; ghs: string[] }
export interface LaunchOptions { data: string; rel?: string; node?: boolean; offline?: boolean; env?: Record<string, string> }
export const logs = (data: string) => ({ curl: path.join(data, "curl.log"), gh: path.join(data, "gh.log") });
export const readLog = (f: string) => (fs.existsSync(f) ? lines(fs.readFileSync(f, "utf8")) : []);
/** The environment a launch runs in; it also clears the fake tools' logs. */
export function launchEnv(o: LaunchOptions): Record<string, string> {
  const l = logs(o.data);
  fs.rmSync(l.curl, { force: true }), fs.rmSync(l.gh, { force: true });
  return {
    PATH: toolsDir(o.node ?? false), HOME: o.data, CLAUDE_PLUGIN_DATA: o.data, CHIRON_RELEASE_URL: BASE,
    FAKE_LOG: l.curl, FAKE_GH_LOG: l.gh, FAKE_RELEASE: o.rel ?? "", FAKE_OFFLINE: o.offline ? "1" : "", ...o.env,
  };
}
export function launch(root: string, args: string[], o: LaunchOptions & { input?: string }): Run {
  const env = launchEnv(o), l = logs(o.data);
  const r = spawnSync(SH, [path.join(root, "bin", "chiron"), ...args], { env, encoding: "utf8", ...(o.input === undefined ? {} : { input: o.input }) });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, curls: readLog(l.curl), ghs: readLog(l.gh) };
}

export const cached = (data: string) => path.join(data, "bin", VERSION);
