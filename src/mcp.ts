import * as fs from "node:fs";
import * as path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { VERSION } from "./core/version.js";
import { logPath } from "./server-log.js";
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

/** Tool profiles. `review` is what a session away from the project needs: review, practice, plan and progress; no project, registry or export tools. */
export const REVIEW_TOOLS = [
  "chiron_review_queue", "chiron_review_record", "chiron_item_check", "chiron_attempt_record", "chiron_hint_record", "chiron_self_report",
  "chiron_plan", "chiron_progress", "chiron_resume", "chiron_session_start", "chiron_session_end",
] as const;
export type ToolProfile = "review" | "all";
export const TOOL_PROFILES: readonly ToolProfile[] = ["review", "all"];

/** Keep only the profile's tools; a call to any other is refused, not just hidden. */
export function withProfile(parts: ServerParts, profile: ToolProfile): ServerParts {
  if (profile === "all") return parts;
  const keep = new Set<string>(REVIEW_TOOLS);
  return {
    ...parts,
    tools: parts.tools.filter((t) => keep.has(t.name)),
    call: (name, args) => (keep.has(name) ? parts.call(name, args) : Promise.resolve({ ok: false, error: { code: "NOT_FOUND", message: `${name} is not in the ${profile} tool profile` } } as Outcome)),
  };
}

/** Load the tools lazily, so a failure while they initialize is caught here instead of killing the process. */
export async function loadParts(o: { projectFilesOnly?: boolean; servedRoots?: readonly string[] } = {}): Promise<ServerParts> {
  const [{ TOOLS, invoke }, { SERVER_INSTRUCTIONS }, { defaultRuntime }, { NOT_SERVED_REMOTELY }] = await Promise.all([
    import("./tools/registry.js"),
    import("./tools/instructions.js"),
    import("./runtime.js"),
    import("./storage/project.js"),
  ]);
  const rt = { ...defaultRuntime("mcp"), ...(o.projectFilesOnly ? { projectFilesOnly: true } : {}), ...(o.servedRoots ? { servedRoots: o.servedRoots } : {}) };
  // Tools a remote transport refuses are not listed either (invoke refuses them too).
  const tools = o.servedRoots ? TOOLS.filter((t) => !NOT_SERVED_REMOTELY.includes(t.name)) : TOOLS;
  // The server never derives the project from its own working directory.
  return { tools, instructions: SERVER_INSTRUCTIONS, call: (name, args) => invoke(rt, name, args, { discover: false }) };
}

/** Append one line; logging must never be the thing that stops the server. */
export function logLine(env: Env, what: string, e: unknown): string {
  const file = logPath({ env });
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
export async function runStdio(profile: ToolProfile = "all"): Promise<void> {
  const { StdioServerTransport } = await import("@modelcontextprotocol/sdk/server/stdio.js");
  process.on("uncaughtException", (e) => void logLine(process.env, "uncaught exception", e));
  process.on("unhandledRejection", (e) => void logLine(process.env, "unhandled rejection", e));
  await serve(new StdioServerTransport(), async () => withProfile(await loadParts(), profile));
}
