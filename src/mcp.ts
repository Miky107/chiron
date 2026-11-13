import * as fs from "node:fs";
import * as path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { VERSION } from "./core/version.js";
import { configDirOf } from "./storage/project.js";
import type { Outcome, Tool } from "./tools/registry.js";

// The MCP server never exits before answering initialize: when the tools cannot load it still connects, says why in
// its instructions and in one tool, and logs the cause to the plugin data dir. A host then shows a cause, not
// CONNECTION_CLOSED.

export interface ServerParts {
  tools: Tool[];
  instructions: string;
  call(name: string, args: unknown): Promise<Outcome>;
}

type Env = Record<string, string | undefined>;

/** Load the tools lazily, so a failure while they initialize is caught here instead of killing the process. */
export async function loadParts(): Promise<ServerParts> {
  const [{ TOOLS, invoke }, { SERVER_INSTRUCTIONS }, { defaultRuntime }] = await Promise.all([
    import("./tools/registry.js"),
    import("./tools/instructions.js"),
    import("./runtime.js"),
  ]);
  const rt = defaultRuntime("mcp");
  // The server never derives the project from its own working directory.
  return { tools: TOOLS, instructions: SERVER_INSTRUCTIONS, call: (name, args) => invoke(rt, name, args, { discover: false }) };
}

/** Where start-up problems are written: the host's plugin data dir, else Chiron's config dir. */
export function logPath(env: Env): string {
  const dir = env["CLAUDE_PLUGIN_DATA"] || env["PLUGIN_DATA"] || configDirOf({ env });
  return path.join(dir, "server.log");
}

/** Append one line; logging must never be the thing that stops the server. */
export function logLine(env: Env, what: string, e: unknown): string {
  const file = logPath(env);
  const cause = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
  const stack = e instanceof Error && e.stack ? e.stack.split("\n").slice(1, 4).map((l) => l.trim()).join(" | ") : "";
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${new Date().toISOString()} chiron ${VERSION} ${what}: ${cause}${stack ? ` (${stack})` : ""}\n`);
  } catch {
    // The instructions still carry the cause.
  }
  return file;
}

const text = (o: unknown, isError: boolean) => ({ content: [{ type: "text" as const, text: JSON.stringify(o, null, 2) }], ...(isError ? { isError: true } : {}) });

export async function serve(transport: Transport, load: () => Promise<ServerParts> = loadParts, env: Env = process.env): Promise<McpServer> {
  let parts: ServerParts | undefined;
  let failure = "";
  try {
    parts = await load();
  } catch (e) {
    const log = logLine(env, "start-up failed", e);
    failure = `Chiron could not start: ${e instanceof Error ? e.message : String(e)}. The cause is logged in ${log}; run chiron doctor, or reinstall the plugin.`;
  }
  const server = new McpServer({ name: "chiron", version: VERSION }, { instructions: parts?.instructions ?? failure });
  if (parts) {
    const p = parts;
    for (const tool of p.tools) {
      server.registerTool(
        tool.name,
        { title: tool.title, description: tool.description, inputSchema: tool.shape, annotations: { ...tool.annotations } },
        async (args: unknown) => { const out = await p.call(tool.name, args); return text(out, !out.ok); },
      );
    }
  } else {
    server.registerTool(
      "chiron_startup_error",
      { title: "Why Chiron did not start", description: "Chiron failed to start; call this to read the cause.", annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
      async () => text({ ok: false, error: { code: "STARTUP_FAILED", message: failure } }, true),
    );
  }
  await server.connect(transport);
  return server;
}

/** Serve over stdio; errors after start-up are logged instead of ending the session. */
export async function runStdio(): Promise<void> {
  const { StdioServerTransport } = await import("@modelcontextprotocol/sdk/server/stdio.js");
  process.on("uncaughtException", (e) => void logLine(process.env, "uncaught exception", e));
  process.on("unhandledRejection", (e) => void logLine(process.env, "unhandled rejection", e));
  await serve(new StdioServerTransport());
}
