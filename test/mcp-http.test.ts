import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { REVIEW_TOOLS } from "../src/mcp.js";
import { startHttp } from "../src/mcp-http.js";
import { TOOLS } from "../src/tools/registry.js";

const TOKEN = "t".repeat(43);
const ORIGIN = "https://study.example.invalid";
let server: http.Server, url: string;
const lines: string[] = [];

/** Run bin/chiron with its own config dir; resolves on exit with the one JSON line it printed. */
function chiron(args: string[], cfg: string): Promise<{ code: number | null; json: any }> {
  return new Promise((resolve, reject) => {
    const p = spawn(path.resolve("bin/chiron"), args, { env: { PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`, CHIRON_CONFIG_DIR: cfg }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    p.stdout.on("data", (c) => (out += c));
    const timer = setTimeout(() => { p.kill(); reject(new Error(`timed out: ${args.join(" ")}`)); }, 10000);
    p.on("close", (code) => { clearTimeout(timer); resolve({ code, json: JSON.parse(out.split("\n")[0]!) }); });
  });
}
async function connect(at: string): Promise<Client> {
  const client = new Client({ name: "test", version: "0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(at), { requestInit: { headers: { authorization: `Bearer ${TOKEN}` } } }));
  return client;
}
/** A project initialized on this machine, as a remote caller cannot create one. */
async function localProject(): Promise<string> {
  const { harness } = await import("./helpers/harness.js");
  const h = await harness();
  await h.data("chiron_project_init", { name: "P", objective: "o" });
  return h.dir;
}
const cfgDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "chiron-httpcfg-"));
const post = (headers: Record<string, string>) =>
  fetch(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }) });

/** POST tools/list with a chosen Host header, which fetch does not let a caller set. */
const postWithHost = (at: string, host: string, auth = `Bearer ${TOKEN}`) =>
  new Promise<number>((resolve, reject) => {
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
    const req = http.request(at, { method: "POST", headers: { host, authorization: auth, "content-type": "application/json", accept: "application/json, text/event-stream" } }, (res) => { res.resume(); resolve(res.statusCode ?? 0); });
    req.on("error", reject);
    req.end(body);
  });

beforeAll(async () => {
  ({ server, url } = await startHttp({ host: "127.0.0.1", port: 0, token: TOKEN, allowOrigins: [ORIGIN], log: (l) => lines.push(l) }));
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe("MCP over Streamable HTTP", () => {
  it("reports the port the socket is bound to, not one parsed back from the URL", async () => {
    const one = await startHttp({ host: "127.0.0.1", port: 0, token: TOKEN, allowOrigins: [], log: () => undefined });
    expect(one.port).toBe((one.server.address() as net.AddressInfo).port);
    expect(one.port).toBeGreaterThan(0);
    expect(one.url).toBe(`http://127.0.0.1:${one.port}/mcp`);
    await new Promise<void>((res) => one.server.close(() => res()));
  });

  it("answers the health check without a token", async () => {
    const r = await fetch(url.replace(/\/mcp$/, "/healthz"));
    expect(r.status).toBe(200);
    expect((await r.text()).trim()).toBe("ok");
  });

  it("answers 401 with a Bearer challenge when the token is missing or wrong", async () => {
    for (const h of [{} as Record<string, string>, { authorization: "Bearer nope" }, { authorization: `Basic ${TOKEN}` }, { authorization: `Bearer ${TOKEN}x` }]) {
      const r = await post(h);
      expect(r.status, JSON.stringify(h)).toBe(401);
      expect(r.headers.get("www-authenticate")).toBe("Bearer");
    }
  });

  it("answers 403 to a foreign Origin even with the token, and serves an allowed one", async () => {
    expect((await post({ authorization: `Bearer ${TOKEN}`, origin: "https://elsewhere.example.invalid" })).status).toBe(403);
    expect((await post({ authorization: `Bearer ${TOKEN}`, origin: ORIGIN })).status).toBe(200);
  });

  it("accepts the Bearer scheme in any case (RFC 7235), never another scheme", async () => {
    for (const scheme of ["bearer", "BEARER", "BeArEr"]) expect((await post({ authorization: `${scheme} ${TOKEN}` })).status, scheme).toBe(200);
    expect((await post({ authorization: `Bearer  ${TOKEN}` })).status).toBe(200);
    expect((await post({ authorization: `Bearers ${TOKEN}` })).status).toBe(401);
  });

  it("answers 403 to a Host that is not a loopback name, even with the token, and serves loopback ones", async () => {
    const port = new URL(url).port;
    for (const h of [`evil.example.invalid:${port}`, "evil.example.invalid", `localhost.evil.example.invalid:${port}`, `10.0.0.1:${port}`, "[bad"]) {
      expect(await postWithHost(url, h), h).toBe(403);
    }
    for (const h of [`127.0.0.1:${port}`, `localhost:${port}`, "LOCALHOST", `[::1]:${port}`]) expect(await postWithHost(url, h), h).toBe(200);
    expect(await postWithHost(url.replace(/\/mcp$/, "/healthz"), "evil.example.invalid", "")).toBe(403);
  });

  it("leaves the Host to the reverse proxy with --public", async () => {
    const pub = await startHttp({ host: "127.0.0.1", port: 0, token: TOKEN, allowOrigins: [], public: true, log: () => undefined });
    expect(await postWithHost(pub.url, "study.example.invalid")).toBe(200);
    await new Promise<void>((res) => pub.server.close(() => res()));
  });

  it("answers 404 to a request target that is not a path, and keeps serving", async () => {
    const { port } = new URL(url);
    const status = await new Promise<string>((resolve, reject) => {
      const s = net.connect(Number(port), "127.0.0.1", () => s.end("GET // HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n"));
      let out = "";
      s.on("data", (c) => (out += c)).on("end", () => resolve(out.split("\r\n")[0]!)).on("error", reject);
    });
    expect(status).toBe("HTTP/1.1 404 Not Found");
    expect((await fetch(url.replace(/\/mcp$/, "/healthz"))).status).toBe(200);
  });

  it("answers 413 to a body over 4 MiB instead of dropping the connection", async () => {
    const big = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { pad: "x".repeat(5 * 1024 * 1024) } });
    const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${TOKEN}` }, body: big });
    expect(r.status).toBe(413);
    expect((await r.json()).error.message).toBe("request too large");
  });

  it("serves the tools to an MCP client that sends the token, statelessly, and logs the call without the token", async () => {
    const client = await connect(url);
    expect(client.getServerVersion()?.name).toBe("chiron");
    const r: any = await client.callTool({ name: "chiron_resume", arguments: {} });
    expect(r.isError).toBeFalsy();
    expect(JSON.parse(r.content[0].text).data).toMatchObject({ status: "no_study" });
    await client.close();
    expect(lines.some((l) => / 200 POST \/mcp tools\/call chiron_resume$/.test(l))).toBe(true);
    expect(lines.join("\n")).not.toContain(TOKEN);
  });
});

describe("the review tool profile", () => {
  it("the README names exactly the review tools", () => {
    const line = fs.readFileSync("README.md", "utf8").split("\n").find((l) => l.includes("only the review profile is served"))!;
    const listed = /only the review profile is served \(([^)]*)\)/.exec(line)![1]!.match(/chiron_\w+/g);
    expect(listed).toEqual([...REVIEW_TOOLS]);
  });
  it("lists exactly the review tools by default, and every tool but project init with --tools all", async () => {
    const review = await connect(url);
    expect((await review.listTools()).tools.map((t) => t.name).sort()).toEqual([...REVIEW_TOOLS].sort());
    const r: any = await review.callTool({ name: "chiron_project_init", arguments: { project_root: os.tmpdir(), name: "P", objective: "o" } });
    expect(r.isError).toBe(true);
    await review.close();
    const all = await startHttp({ host: "127.0.0.1", port: 0, token: TOKEN, allowOrigins: [], tools: "all", log: () => undefined });
    const full = await connect(all.url);
    // Every tool, except the one that creates a project: a remote caller cannot pick a new directory.
    expect((await full.listTools()).tools.map((t) => t.name).sort()).toEqual(TOOLS.map((t) => t.name).filter((n) => n !== "chiron_project_init").sort());
    await full.close();
    await new Promise<void>((res) => all.server.close(() => res()));
  });

  it("round-trips a review: recorded over the review profile, then read back in progress", async () => {
    const dir = await localProject();
    const all = await startHttp({ host: "127.0.0.1", port: 0, token: TOKEN, allowOrigins: [], tools: "all", projects: [dir], log: () => undefined });
    const setup = await connect(all.url);
    const call = async (c: Client, name: string, args: Record<string, unknown>) => {
      const r: any = await c.callTool({ name, arguments: { project_root: dir, ...args } });
      expect(r.isError, `${name}: ${r.content[0].text}`).toBeFalsy();
      return JSON.parse(r.content[0].text).data;
    };
    await call(setup, "chiron_competency_upsert", { id: "c", name: "C" });
    await setup.close();
    await new Promise<void>((res) => all.server.close(() => res()));
    const rev = await startHttp({ host: "127.0.0.1", port: 0, token: TOKEN, allowOrigins: [], projects: [dir], log: () => undefined });
    const review = await connect(rev.url);
    expect((await call(review, "chiron_review_record", { competency: "c", outcome: "recalled" })).created).toBe(true);
    const row = (await call(review, "chiron_progress", { competency: "c" })).competencies[0];
    expect(row.memory.first_tries).toBe(1);
    await review.close();
    await new Promise<void>((res) => rev.server.close(() => res()));
    expect(fs.readdirSync(path.join(dir, ".chiron", "reviews"))).toHaveLength(1);
  });
});

describe("files outside the project over HTTP", () => {
  it("refuses allow_external and preserve of an outside file, and still records and preserves a file inside the project", async () => {
    const dir = await localProject();
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "chiron-httpout-"));
    fs.writeFileSync(path.join(outside, "notes.txt"), "outside\n");
    fs.writeFileSync(path.join(dir, "work.txt"), "inside\n");
    const all = await startHttp({ host: "127.0.0.1", port: 0, token: TOKEN, allowOrigins: [], tools: "all", projects: [dir], log: () => undefined });
    const c = await connect(all.url);
    const call = async (name: string, args: Record<string, unknown>) => { const t = ((await c.callTool({ name, arguments: { project_root: dir, ...args } })) as any).content[0].text; try { return JSON.parse(t); } catch { throw new Error(`${name}: ${t}`); } };
    await call("chiron_competency_upsert", { id: "c", name: "C" });
    const act = (await call("chiron_activity_create", { title: "t", kind: "writing", goal: "g", success_condition: "s", competencies: ["c"] })).data.activity.id;
    const attempt = (artifacts: unknown[]) => call("chiron_attempt_record", { activity_id: act, type: "solution", summary: "s", fidelity: "summary", assistance_level: "none", assistance_evidence: "observed", artifacts });
    const ext = path.join(outside, "notes.txt");
    for (const spec of [{ path: ext, allow_external: true }, { path: ext, allow_external: true, preserve: true }, { path: ext, preserve: true }]) {
      const r = await attempt([spec]);
      expect(r.ok, JSON.stringify(spec)).toBe(false);
      expect(r.error.code).toBe("EXTERNAL_NOT_ALLOWED");
      expect(r.error.hint ?? "").not.toContain("allow_external=true");
    }
    const ok = await attempt([{ path: path.join(dir, "work.txt"), preserve: true }]);
    expect(ok.ok, JSON.stringify(ok)).toBe(true);
    expect(fs.readdirSync(path.join(dir, ".chiron", "snapshots")).filter((n) => !n.startsWith("."))).toHaveLength(1);
    await c.close();
    await new Promise<void>((res) => all.server.close(() => res()));
  });
});

describe("chiron mcp --http refusals and the token file", () => {
  it("refuses a non-loopback host without --public", async () => {
    const r = await chiron(["mcp", "--http", "--host", "0.0.0.0", "--port", "0"], cfgDir());
    expect(r.code).toBe(1);
    expect(r.json.error.code).toBe("INVALID_INPUT");
    expect(r.json.error.message).toContain("0.0.0.0");
    expect(r.json.error.hint).toContain("--public --allow-origin");
  });

  it("refuses a token file that group or others can read", async () => {
    const cfg = cfgDir();
    fs.writeFileSync(path.join(cfg, "http-token"), "x".repeat(43) + "\n");
    fs.chmodSync(path.join(cfg, "http-token"), 0o644);
    const r = await chiron(["mcp", "--http", "--port", "0"], cfg);
    expect(r.code).toBe(1);
    expect(r.json.error.code).toBe("INVALID_CONFIG");
    expect(r.json.error.message).toContain("644");
  });

  it("creates the token with mode 0600, prints it again, and rotates it", async () => {
    const cfg = cfgDir();
    const first = await chiron(["mcp", "token"], cfg);
    expect(first.code).toBe(0);
    expect(first.json.data.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(fs.statSync(first.json.data.file).mode & 0o777).toBe(0o600);
    expect((await chiron(["mcp", "token"], cfg)).json.data.token).toBe(first.json.data.token);
    const rotated = await chiron(["mcp", "token", "--rotate"], cfg);
    expect(rotated.json.data.token).not.toBe(first.json.data.token);
    expect(fs.readFileSync(first.json.data.file, "utf8").trim()).toBe(rotated.json.data.token);
    expect(fs.statSync(first.json.data.file).mode & 0o777).toBe(0o600);
  });

  it("prints its usage and exits 0 on --help, starting nothing", async () => {
    const cfg = cfgDir();
    const out = await new Promise<{ code: number | null; text: string }>((resolve) => {
      const p = spawn(path.resolve("bin/chiron"), ["mcp", "--http", "--help"], { env: { PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`, CHIRON_CONFIG_DIR: cfg }, stdio: ["ignore", "pipe", "pipe"] });
      let text = "";
      p.stdout.on("data", (c) => (text += c));
      p.on("close", (code) => resolve({ code, text }));
    });
    expect(out.code).toBe(0);
    expect(out.text).toContain("chiron mcp --http");
    expect(out.text).toContain("--tools review|all");
    expect(fs.readdirSync(cfg)).toEqual([]);
  });

  it("rejects HTTP flags without --http", async () => {
    const r = await chiron(["mcp", "--port", "9"], cfgDir());
    expect(r.code).toBe(1);
    expect(r.json.error.code).toBe("INVALID_INPUT");
  });
});

describe("doctor on the HTTP transport", () => {
  const checksOf = async (cfg: string) => {
    const { doctor } = await import("../src/doctor.js");
    const { harness } = await import("./helpers/harness.js");
    const h = await harness();
    const r = await doctor({ ...h.rt, configDir: cfg }, { pluginRoot: path.resolve(".") });
    const by = new Map(r.checks.map((c) => [c.name, c]));
    return { http_token: by.get("http_token")!, http_listener: by.get("http_listener")! };
  };

  it("reports no token and no listener, then a private token, then a readable one as a failure", async () => {
    const cfg = cfgDir();
    let c = await checksOf(cfg);
    expect([c.http_token.status, c.http_listener.status]).toEqual(["pass", "pass"]);
    expect(c.http_token.detail).toContain("no HTTP token file");
    await chiron(["mcp", "token"], cfg);
    c = await checksOf(cfg);
    expect(c.http_token).toMatchObject({ status: "pass", detail: expect.stringContaining("mode 600") });
    fs.chmodSync(path.join(cfg, "http-token"), 0o640);
    c = await checksOf(cfg);
    expect(c.http_token).toMatchObject({ status: "fail", detail: expect.stringContaining("mode 640") });
    expect(c.http_token.hint).toContain("--rotate");
  });

  const listen = (cfg: string, extra: string[] = [], port = "0") => {
    const p = spawn(path.resolve("bin/chiron"), ["mcp", "--http", "--port", port, ...extra], { env: { PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`, CHIRON_CONFIG_DIR: cfg }, stdio: ["ignore", "pipe", "pipe"] });
    const started: Promise<any> = new Promise((resolve) => { let out = ""; p.stdout.on("data", (c) => { out += c; if (out.includes("\n")) resolve(JSON.parse(out.split("\n")[0]!)); }); });
    const stop = () => new Promise((resolve) => { p.on("close", resolve); p.kill("SIGTERM"); });
    return { started, stop };
  };
  const recordOf = (u: string) => `http-listener-${new URL(u).port}.json`;

  it("reports a running listener with its URL and profile, and a stale listener file once it is gone", async () => {
    const cfg = cfgDir();
    const one = listen(cfg);
    const started = await one.started;
    expect(started.data.port).toBe(Number(new URL(started.data.url).port));
    expect(fs.existsSync(path.join(cfg, `http-listener-${started.data.port}.json`))).toBe(true);
    let c = await checksOf(cfg);
    expect(c.http_listener.status).toBe("pass");
    expect(c.http_listener.detail).toContain(started.data.url);
    expect(c.http_listener.detail).toContain("review tools, loopback only");
    expect(c.http_listener.detail).toContain("awake");
    await one.stop();
    expect(fs.readdirSync(cfg).filter((n) => n.startsWith("http-listener"))).toEqual([]);
    fs.writeFileSync(path.join(cfg, "http-listener-1.json"), JSON.stringify({ url: "http://127.0.0.1:1/mcp", pid: 2 ** 22 + 7, started_at: "2026-01-01T00:00:00.000Z", tools: "review", public: false }));
    c = await checksOf(cfg);
    expect(c.http_listener.status).toBe("warn");
    expect(c.http_listener.hint).toContain("http-listener-1.json");
  });

  it("keeps one record per port, so two listeners are both listed and stopping one leaves the other", async () => {
    const cfg = cfgDir();
    const a = listen(cfg);
    const b = listen(cfg, ["--tools", "all"]);
    const [sa, sb] = await Promise.all([a.started, b.started]);
    expect(sa.data.url).not.toBe(sb.data.url);
    let c = await checksOf(cfg);
    expect(c.http_listener.status).toBe("pass");
    expect(c.http_listener.detail).toContain(sa.data.url);
    expect(c.http_listener.detail).toContain(sb.data.url);
    expect(c.http_listener.detail).toContain("all tools");
    await a.stop();
    expect(fs.existsSync(path.join(cfg, recordOf(sa.data.url)))).toBe(false);
    c = await checksOf(cfg);
    expect(c.http_listener.status).toBe("pass");
    expect(c.http_listener.detail).not.toContain(sa.data.url);
    expect(c.http_listener.detail).toContain(sb.data.url);
    await b.stop();
  });

  it("keeps both records when 127.0.0.1 and ::1 listen on the same port, and stopping one leaves the other", async () => {
    const cfg = cfgDir();
    const a = listen(cfg);
    const sa = await a.started;
    const port = new URL(sa.data.url).port;
    const b = listen(cfg, ["--host", "::1"], port);
    const sb = await b.started;
    expect(sb.ok).toBe(true);
    let c = await checksOf(cfg);
    expect(c.http_listener.status).toBe("pass");
    expect(c.http_listener.detail).toContain(sa.data.url);
    expect(c.http_listener.detail).toContain(sb.data.url);
    await b.stop();
    c = await checksOf(cfg);
    expect(c.http_listener.status).toBe("pass");
    expect(c.http_listener.detail).toContain(sa.data.url);
    expect(c.http_listener.detail).not.toContain(sb.data.url);
    await a.stop();
    expect(fs.readdirSync(cfg).filter((n) => n.startsWith("http-listener"))).toEqual([]);
  });
});
