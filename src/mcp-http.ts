import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import * as fs from "node:fs";
import * as http from "node:http";
import * as path from "node:path";
import { ChironError } from "./core/errors.js";
import { TOOL_PROFILES, loadParts, runStdio, serve, withProfile, type ServerParts, type ToolProfile } from "./mcp.js";
import { configDirOf, loadProject, type Runtime } from "./storage/project.js";

// MCP over Streamable HTTP, stateless: every POST /mcp gets its own server and transport, so nothing is kept
// between requests and writes take the same per-record locks as stdio. It binds loopback unless told otherwise,
// and every request needs the bearer token kept in a 0600 file in Chiron's config dir.

type Env = Record<string, string | undefined>;

type Where = Pick<Runtime, "env" | "configDir">;
/** The bearer token file: `$XDG_CONFIG_HOME/chiron/http-token` (or Chiron's config dir), mode 0600. */
export const tokenPath = (rt: Where): string => path.join(configDirOf(rt), "http-token");
/** Written while `chiron mcp --http` listens on `port`, so doctor can report it; one per port, so listeners never clobber each other. Holds no secret. */
export const listenerPath = (rt: Where, port: number): string => path.join(configDirOf(rt), `http-listener-${port}.json`);
/** Listener records in the config dir: `-<port>`, `-<port>-<pid>` when another address holds the same port, or the single `http-listener.json` older versions wrote. */
export const LISTENER_FILE = /^http-listener(-\d+){0,2}\.json$/;
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; } };

/** Write this listener's record; 127.0.0.1 and ::1 can share a port, so a live record for it is kept and this one gets its pid in the name. */
function writeListener(rt: Where, port: number, record: Listener): string {
  const text = JSON.stringify(record) + "\n";
  const main = listenerPath(rt, port);
  try { fs.writeFileSync(main, text, { mode: 0o600, flag: "wx" }); return main; } catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
  let other: number | undefined;
  try { other = (JSON.parse(fs.readFileSync(main, "utf8")) as Listener).pid; } catch { /* unreadable: replaced below */ }
  const file = other !== undefined && other !== process.pid && alive(other) ? path.join(configDirOf(rt), `http-listener-${port}-${process.pid}.json`) : main;
  fs.writeFileSync(file, text, { mode: 0o600 });
  return file;
}
export interface Listener { url: string; pid: number; started_at: string; tools: ToolProfile; public: boolean }

const newToken = () => randomBytes(32).toString("base64url");

/** Write a fresh token with mode 0600; the file is replaced in one rename, never left half-written. */
export function writeToken(file: string): string {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const token = newToken();
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, token + "\n", { mode: 0o600, flag: "wx" });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, file);
  return token;
}

/** Read the token, refusing a file others can read: whoever reads it can act as the learner. */
export function readToken(file: string): string {
  let st: fs.Stats;
  try { st = fs.statSync(file); } catch { throw new ChironError("NOT_FOUND", `no token file at ${file}`, "chiron mcp token creates one"); }
  if (!st.isFile()) throw new ChironError("INVALID_CONFIG", `${file} is not a regular file`);
  if (st.mode & 0o077) throw new ChironError("INVALID_CONFIG", `token file ${file} is readable by group or others (mode ${(st.mode & 0o777).toString(8)})`, `chmod 600 ${file}, or chiron mcp token --rotate`);
  const token = fs.readFileSync(file, "utf8").trim();
  if (token.length < 32) throw new ChironError("INVALID_CONFIG", `token in ${file} is too short`, "chiron mcp token --rotate");
  return token;
}

/** The token, creating the file on first use. */
export function ensureToken(file: string): string {
  return fs.existsSync(file) ? readToken(file) : writeToken(file);
}

export const isLoopback = (host: string) => host === "localhost" || host === "::1" || /^127(\.\d{1,3}){3}$/.test(host);

export interface HttpOptions {
  host: string;
  port: number;
  token: string;
  allowOrigins: string[];
  /** Behind a reverse proxy: the Host header is the proxy's to check, so any is accepted. */
  public?: boolean;
  /** Which tools to serve; `review` unless asked otherwise. */
  tools?: ToolProfile;
  /** Project roots served besides the registered ones (`--project`); a call naming any other project_root is refused. */
  projects?: readonly string[];
  load?: () => Promise<ServerParts>;
  env?: Env;
  /** One line per call; never the token or the arguments. */
  log?: (line: string) => void;
}

const MAX_BODY = 4 * 1024 * 1024;
const digest = (s: string) => createHash("sha256").update(s).digest();

function send(res: http.ServerResponse, status: number, body: string, headers: Record<string, string> = {}) {
  res.writeHead(status, { "content-type": "text/plain; charset=utf-8", ...headers }).end(body + "\n");
}
const rpcError = (res: http.ServerResponse, status: number, code: number, message: string) =>
  send(res, status, JSON.stringify({ jsonrpc: "2.0", error: { code, message }, id: null }), { "content-type": "application/json" });

/** Past this much, an oversize body is no longer drained for a clean 413: the connection is dropped. */
const MAX_DRAIN = 4 * MAX_BODY;

/** The body, or undefined when it is over MAX_BODY: the rest is read and discarded so the client gets its 413. */
function readBody(req: http.IncomingMessage): Promise<string | undefined> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_DRAIN) { resolve(undefined); req.destroy(); } else if (size <= MAX_BODY) chunks.push(c);
    });
    req.on("end", () => resolve(size > MAX_BODY ? undefined : Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

/** What a call was, for the log: the JSON-RPC method, and the tool for tools/call. */
function describeCall(body: unknown): string {
  const one = (m: any) => (m && typeof m === "object" ? `${m.method ?? "response"}${m.method === "tools/call" && typeof m.params?.name === "string" ? ` ${m.params.name}` : ""}` : "?");
  return Array.isArray(body) ? body.map(one).join(",") : one(body);
}

/** The host name in a Host header, lowercased and without port or IPv6 brackets; undefined when it does not parse. */
function hostName(header: string | undefined): string | undefined {
  if (!header) return undefined;
  try { return new URL(`http://${header}`).hostname.replace(/^\[(.*)\]$/, "$1").toLowerCase(); } catch { return undefined; }
}

/** Start listening; resolves once bound, with the port and URL actually served (port 0 picks a free one). */
export async function startHttp(o: HttpOptions): Promise<{ server: http.Server; url: string; port: number }> {
  const { StreamableHTTPServerTransport } = await import("@modelcontextprotocol/sdk/server/streamableHttp.js");
  // Over HTTP a caller is not at this machine: it never gets a file from outside the project (allow_external is refused),
  // never creates a project, and names only projects this machine serves (registered, or --project at start).
  const parts = (o.load ?? (() => loadParts({ projectFilesOnly: true, servedRoots: o.projects ?? [] })))().then((p) => withProfile(p, o.tools ?? "review"));
  parts.catch(() => undefined); // serve() reports a failed load to each client.
  const expected = digest(o.token);
  const log = o.log ?? ((l: string) => void process.stderr.write(l + "\n"));
  const origins = new Set(o.allowOrigins);

  const server = http.createServer(async (req, res) => {
    // A target such as `//` is not a URL path; it must answer 404, not throw out of this handler and stop the process.
    let pathname = "";
    try { pathname = new URL(req.url ?? "/", "http://localhost").pathname; } catch { /* not a path: falls through to 404 */ }
    let what = `${req.method} ${pathname || "(not a path)"}`;
    res.on("finish", () => log(`${new Date().toISOString()} ${res.statusCode} ${what}`));
    try {
      // DNS rebinding: a page on another name that resolves to 127.0.0.1 still sends its own Host, so only loopback names pass.
      if (!o.public) {
        const name = hostName(req.headers.host);
        if (name === undefined || !isLoopback(name)) return send(res, 403, "host not allowed");
      }
      if (pathname === "/healthz" && req.method === "GET") return send(res, 200, "ok");
      if (pathname !== "/mcp") return send(res, 404, "not found");
      const origin = req.headers.origin;
      if (origin !== undefined && !origins.has(origin)) return send(res, 403, "origin not allowed");
      const auth = req.headers.authorization ?? "";
      const given = /^bearer +(\S+)$/i.exec(auth)?.[1]; // the scheme is case-insensitive (RFC 7235 §2.1)
      if (!given || !timingSafeEqual(digest(given), expected)) return send(res, 401, "unauthorized", { "www-authenticate": "Bearer" });
      if (req.method !== "POST") return send(res, 405, "method not allowed", { allow: "POST" });
      const text = await readBody(req);
      if (text === undefined) {
        res.setHeader("connection", "close");
        return rpcError(res, 413, -32600, "request too large");
      }
      let body: unknown;
      try { body = JSON.parse(text); } catch { return rpcError(res, 400, -32700, "parse error"); }
      what = `POST /mcp ${describeCall(body)}`;
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      const mcp = await serve(transport, () => parts, o.env ?? process.env);
      res.on("close", () => { void transport.close(); void mcp.close(); });
      await transport.handleRequest(req, res, body);
    } catch (e) {
      if (!res.headersSent) rpcError(res, 500, -32603, e instanceof Error ? e.message : String(e));
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(o.port, o.host, () => { server.off("error", reject); resolve(); });
  });
  // The bound port comes from the socket, never from a URL: WHATWG URL drops a scheme-default port (80), which would read back as 0.
  const addr = server.address();
  const port = addr && typeof addr === "object" ? addr.port : o.port;
  const host = o.host.includes(":") ? `[${o.host}]` : o.host;
  return { server, url: `http://${host}:${port}/mcp`, port };
}

const MCP_USAGE = `Usage:
  chiron mcp [--tools review|all]                serve the tools over MCP on stdio (all tools by default)
  chiron mcp --http [--host 127.0.0.1] [--port 8765] [--allow-origin <o>] [--public] [--tools review|all] [--project <dir>]...
                                                 serve MCP over Streamable HTTP; every request needs the bearer token;
                                                 only the review tools unless --tools all; without --public, a Host
                                                 header that is not a loopback name gets 403; calls may name only
                                                 registered projects and those given with --project, and never
                                                 initialize one
  chiron mcp token [--rotate]                    print (or replace) the HTTP bearer token, kept in a 0600 file
`;

/** `chiron mcp [--tools review|all] [token [--rotate]] [--http [--host h] [--port n] [--allow-origin o] [--public] [--project dir]...]`. Results are one JSON line. */
export async function runMcp(argv: string[], env: Env = process.env): Promise<void> {
  if (argv.includes("--help") || argv.includes("-h")) { process.stdout.write(MCP_USAGE); return; }
  const say = (o: unknown) => process.stdout.write(JSON.stringify(o) + "\n");
  const fail = (code: string, message: string, hint?: string): never => {
    say({ ok: false, error: { code, message, ...(hint ? { hint } : {}) } });
    process.exit(1);
  };
  const VALUE = new Set(["--host", "--port", "--allow-origin", "--tools", "--project"]);
  const BOOL = new Set(["--http", "--public", "--rotate"]);
  const flags = new Map<string, string>();
  const origins: string[] = [];
  const projects: string[] = [];
  const pos: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (BOOL.has(a)) flags.set(a, "true");
    else if (VALUE.has(a)) {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) fail("INVALID_INPUT", `${a} needs a value`);
      if (a === "--allow-origin") origins.push(...v!.split(",").map((s) => s.trim()).filter(Boolean));
      else if (a === "--project") projects.push(v!);
      else if (flags.has(a)) fail("INVALID_INPUT", `${a} given twice`);
      else flags.set(a, v!);
    } else if (a.startsWith("-")) fail("INVALID_INPUT", `unknown flag ${a}`, `flags: ${[...VALUE, ...BOOL].join(", ")}`);
    else pos.push(a);
  }
  const file = tokenPath({ env });
  try {
    if (pos[0] === "token") {
      if (pos.length > 1 || [...flags.keys()].some((f) => f !== "--rotate") || origins.length || projects.length) fail("INVALID_INPUT", "chiron mcp token takes only --rotate");
      const token = flags.has("--rotate") ? writeToken(file) : ensureToken(file);
      say({ ok: true, data: { token, file, rotated: flags.has("--rotate") } });
      return;
    }
    if (pos.length) fail("INVALID_INPUT", `unexpected argument ${pos[0]}`, "chiron mcp [token [--rotate]] [--http ...]");
    if (flags.has("--rotate")) fail("INVALID_INPUT", "--rotate goes with chiron mcp token");
    const tools = flags.get("--tools");
    if (tools !== undefined && !(TOOL_PROFILES as readonly string[]).includes(tools)) fail("INVALID_INPUT", `--tools must be ${TOOL_PROFILES.join(" or ")}, got ${tools}`);
    if (!flags.has("--http")) {
      if ([...flags.keys()].some((f) => f !== "--tools") || origins.length || projects.length) fail("INVALID_INPUT", "--host, --port, --allow-origin, --project and --public need --http");
      return runStdio((tools as ToolProfile | undefined) ?? "all");
    }
    const host = flags.get("--host") ?? "127.0.0.1";
    const portText = flags.get("--port") ?? "8765";
    const port = Number(portText);
    if (!/^\d+$/.test(portText) || port > 65535) fail("INVALID_INPUT", `--port must be 0-65535, got ${portText}`);
    if (!isLoopback(host) && !flags.has("--public")) {
      fail("INVALID_INPUT", `refusing to listen on ${host}: it is reachable from other machines`, "keep the default 127.0.0.1, or put a TLS reverse proxy in front and pass --public --allow-origin");
    }
    // Each --project must already be a Chiron project here; it is served by the path given and by its real path.
    const served: string[] = [];
    for (const p of projects) served.push(path.resolve(p), (await loadProject(path.resolve(p))).root);
    const token = ensureToken(file);
    const profile = (tools as ToolProfile | undefined) ?? "review";
    const { server, url, port: bound } = await startHttp({ host, port, token, allowOrigins: origins, tools: profile, env, public: flags.has("--public"), projects: served });
    // Record the listener before announcing it, so whoever reads the URL also finds the record (and a failed write is the only line).
    const record: Listener = { url, pid: process.pid, started_at: new Date().toISOString(), tools: profile, public: !isLoopback(host) };
    let listener: string;
    try { listener = writeListener({ env }, bound, record); } catch (e) { server.close(); throw e; }
    process.on("exit", () => { try { fs.unlinkSync(listener); } catch { /* already gone */ } });
    say({ ok: true, data: { url, port: bound, tools: profile, health: url.replace(/\/mcp$/, "/healthz"), token_file: file, public: !isLoopback(host), allow_origins: origins } });
    const stop = () => server.close(() => process.exit(0));
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
  } catch (e) {
    if (e instanceof ChironError) fail(e.code, e.message, e.hint);
    fail("IO_ERROR", e instanceof Error ? e.message : String(e));
  }
}
