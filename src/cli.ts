import * as fs from "node:fs";
import * as path from "node:path";
import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { VERSION } from "./core/version.js";
import { isStandalone, pluginRootOf, selfArgs } from "./core/self.js";
import { ChironError } from "./core/errors.js";
import { doctor } from "./doctor.js";
import { sessionStart, sessionStartWithin } from "./hook.js";
import { agentsMd } from "./setup.js";
import { defaultRuntime } from "./runtime.js";
import { projectSelector } from "./storage/project.js";
import { TOOLS, findTool, invoke } from "./tools/registry.js";

// The CLI is meant to be driven by an AI agent: it never prompts or waits on a terminal, every result
// (including usage errors) is one JSON object on stdout, and input schemas are discoverable.

const short = (n: string) => n.replace(/^chiron_/, "").replace(/_/g, "-");
/** Short verbs for the daily loop. Each maps to a tool plus fixed input that the caller's input may extend. */
const ALIASES: Record<string, { tool: string; input?: Record<string, unknown> }> = {
  next: { tool: "chiron_plan", input: { horizon: "next" } },
  today: { tool: "chiron_plan", input: { horizon: "today" } },
  week: { tool: "chiron_plan", input: { horizon: "week" } },
  start: { tool: "chiron_session_start" },
  stop: { tool: "chiron_session_end" },
  quiz: { tool: "chiron_practice_set" },
  exam: { tool: "chiron_exam_build" },
  timeline: { tool: "chiron_progress", input: { view: "timeline" } },
  events: { tool: "chiron_export", input: { format: "ndjson" } },
};
const toolName = (cmd: string) => ALIASES[cmd]?.tool ?? (cmd.startsWith("chiron_") ? cmd : `chiron_${cmd.replace(/-/g, "_")}`);

const HELP = `chiron ${VERSION} — evidence-based learning, practice and assessment records

Usage:
  chiron <command> [--project <path|alias>] [--json '{...}' | --input <file|->] [--pretty]
  chiron init [dir] --name <n> --objective <o>   create .chiron/ in an existing directory
  chiron tools                                   every command with its description (JSON)
  chiron schema <command>                        JSON Schema of a command's input
  chiron doctor [--project <p>]                  check Node, plugin files, registry and project; exit 1 on a failure
  chiron hook session-start                      host SessionStart hook: at most one factual line, always exit 0
  chiron setup agents-md [--file <f>] [--check] [--remove]
                                                 manage a short Chiron block in AGENTS.md (or --file); --check
                                                 writes nothing and exits 1 if a change is due; --remove restores the file
  chiron mcp                                     serve the tools over MCP on stdio
  chiron mcp --http [--host 127.0.0.1] [--port 8765] [--allow-origin <o>] [--public] [--tools review|all]
                                                 serve MCP over Streamable HTTP; every request needs the bearer token;
                                                 only the review tools unless --tools all (stdio serves all by default)
  chiron mcp token [--rotate]                    print (or replace) the HTTP bearer token, kept in a 0600 file

Project: --project <path|alias>, otherwise the nearest .chiron/project.yaml above the
current directory. Chiron never creates a project implicitly and never runs submitted code.
Input: --json '<object>', --input <file>, or --input - to read stdin (stdin is never read otherwise).
Output: one JSON object, {"ok":true,"data":…} or {"ok":false,"error":{code,message,hint?}};
exit code 1 on error. Compact unless --pretty.
Commands: ${TOOLS.map((t) => short(t.name)).join(", ")}
Shortcuts: ${Object.entries(ALIASES).map(([k, v]) => `${k} (${short(v.tool)})`).join(", ")}`;

/** Edit distance, to suggest the intended command for a typo. O(|a|·|b|) on short names. */
function distance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length]!;
}
function unknownCommand(cmd: string): never {
  const names = [...TOOLS.map((t) => short(t.name)), ...Object.keys(ALIASES), "init", "tools", "schema", "doctor", "hook", "setup", "mcp"];
  const best = names.map((n) => [n, distance(short(cmd), n)] as const).sort((x, y) => x[1] - y[1])[0];
  return fail("NOT_FOUND", `unknown command ${cmd}`, best && best[1] <= 3 ? `did you mean ${best[0]}? (chiron tools lists all)` : "chiron tools");
}

const VALUE_FLAGS = new Set(["--project", "--json", "--input", "--name", "--objective"]);
const BOOL_FLAGS = new Set(["--pretty"]);
/** Flags only `setup` takes. */
const SETUP_FLAGS = { value: new Set(["--file"]), bool: new Set(["--pretty", "--check", "--remove"]) };
let pretty = false;

function out(o: unknown, code = 0): never {
  process.stdout.write(JSON.stringify(o, null, pretty ? 2 : undefined) + "\n");
  process.exit(code);
}
const fail = (code: string, message: string, hint?: string): never => out({ ok: false, error: { code, message, ...(hint ? { hint } : {}) } }, 1);

/** Parse flags strictly: an unknown or misspelled flag is an error, never silently ignored. */
function parse(args: string[], positionals: number, known = { value: VALUE_FLAGS, bool: BOOL_FLAGS }): { flags: Map<string, string>; pos: string[] } {
  const { value: VALUE_FLAGS, bool: BOOL_FLAGS } = known;
  const flags = new Map<string, string>();
  const pos: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (BOOL_FLAGS.has(a)) flags.set(a, "true");
    else if (VALUE_FLAGS.has(a)) {
      const v = args[++i];
      if (v === undefined || (v.startsWith("--") && v !== "-")) fail("INVALID_INPUT", `${a} needs a value`);
      if (flags.has(a)) fail("INVALID_INPUT", `${a} given twice`);
      flags.set(a, v!);
    } else if (a.startsWith("-") && a !== "-") fail("INVALID_INPUT", `unknown flag ${a}`, `flags: ${[...VALUE_FLAGS, ...BOOL_FLAGS].join(", ")}`);
    else pos.push(a);
  }
  if (pos.length > positionals) fail("INVALID_INPUT", `unexpected argument ${pos[positionals]}`, "pass input as --json '{...}'");
  return { flags, pos };
}

function readInput(flags: Map<string, string>): Record<string, unknown> {
  const inline = flags.get("--json");
  const file = flags.get("--input");
  if (inline !== undefined && file !== undefined) fail("INVALID_INPUT", "use either --json or --input, not both");
  let text: string | undefined;
  try {
    text = inline ?? (file === "-" ? fs.readFileSync(0, "utf8") : file !== undefined ? fs.readFileSync(file, "utf8") : undefined);
  } catch (e) {
    fail("IO_ERROR", `cannot read input: ${(e as Error).message}`);
  }
  if (text === undefined || !text.trim()) return {};
  let v: unknown;
  try { v = JSON.parse(text); } catch (e) { fail("INVALID_INPUT", `input is not valid JSON: ${(e as Error).message}`); }
  if (!v || typeof v !== "object" || Array.isArray(v)) fail("INVALID_INPUT", "input must be a JSON object");
  return v as Record<string, unknown>;
}

async function main(argv: string[]) {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === "--help" || cmd === "-h" || cmd === "help") return void process.stdout.write(HELP + "\n");
  if (cmd === "--version" || cmd === "-v") return void process.stdout.write(VERSION + "\n");
  if (rest.includes("--help") || rest.includes("-h")) {
    // Command-local help is the command's input schema; other commands get the top-level help.
    if (cmd !== "schema" && findTool(toolName(cmd))) return main(["schema", cmd, ...rest.filter((a) => a === "--pretty")]);
    return void process.stdout.write(HELP + "\n");
  }
  if (cmd === "tools") { pretty = parse(rest, 0).flags.has("--pretty"); return out({ ok: true, data: TOOLS.map((t) => ({ command: short(t.name), tool: t.name, read_only: t.annotations.readOnlyHint, description: t.description })) }); }
  if (cmd === "schema") {
    const { flags, pos } = parse(rest, 1);
    pretty = flags.has("--pretty");
    if (!pos[0]) fail("INVALID_INPUT", "schema needs a command", "chiron tools");
    const t = findTool(toolName(pos[0]!));
    if (!t) unknownCommand(pos[0]!);
    return out({ ok: true, data: { command: short(t!.name), tool: t!.name, description: t!.description, input: zodToJsonSchema(z.object(t!.shape).strict(), { $refStrategy: "none" }) } });
  }

  if (cmd === "hook") return hook(rest);
  if (cmd === "mcp") {
    const { runMcp } = await import("./mcp-http.js");
    return runMcp(rest);
  }
  if (cmd === "setup") {
    const { flags, pos } = parse(rest, 1, SETUP_FLAGS);
    pretty = flags.has("--pretty");
    if (pos[0] !== "agents-md") fail("INVALID_INPUT", `setup takes agents-md${pos[0] ? `, got ${pos[0]}` : ""}`, "chiron setup agents-md [--file <f>] [--check] [--remove]; the plugin itself is installed by the host");
    const file = path.resolve(process.cwd(), flags.get("--file") ?? "AGENTS.md");
    try {
      const r = await agentsMd({ file, remove: flags.has("--remove"), check: flags.has("--check") });
      return out({ ok: r.up_to_date !== false, data: r }, r.up_to_date === false ? 1 : 0);
    } catch (e) {
      if (e instanceof ChironError) fail(e.code, e.message, e.hint);
      throw e;
    }
  }
  if (cmd === "doctor") {
    const { flags } = parse(rest, 0);
    pretty = flags.has("--pretty");
    const rt = defaultRuntime("cli");
    const sel = flags.get("--project");
    const project = sel ? await projectSelector(rt, sel).catch((e) => fail(e.code ?? "IO_ERROR", e.message, e.hint)) : undefined;
    const r = await doctor(rt, { pluginRoot: pluginRootOf(import.meta.url, process.env), standalone: isStandalone(import.meta.url), ...(project ? { project } : {}) });
    return out({ ok: r.ok, data: r }, r.ok ? 0 : 1);
  }

  const { flags, pos } = parse(rest, cmd === "init" ? 1 : 0);
  pretty = flags.has("--pretty");
  const rt = defaultRuntime("cli");
  let input = { ...ALIASES[cmd]?.input, ...readInput(flags) };
  const name = cmd === "init" ? "chiron_project_init" : toolName(cmd);
  if (!findTool(name)) unknownCommand(cmd);
  const sel = flags.get("--project");
  if (cmd === "init") {
    const opt = (f: string, k: string) => (flags.has(f) ? { [k]: flags.get(f) } : {});
    input = { ...input, project_root: sel ?? pos[0] ?? input["project_root"] ?? rt.cwd, ...opt("--name", "name"), ...opt("--objective", "objective") };
  } else if (sel) {
    try {
      input = { ...input, ...(await projectSelector(rt, sel)) };
    } catch (e) {
      if (e instanceof ChironError) fail(e.code, e.message, e.hint);
      throw e;
    }
  }
  const res = await invoke(rt, name, input, { discover: true });
  if (!res.ok && res.error.code === "INVALID_INPUT" && !res.error.hint) out({ ...res, error: { ...res.error, hint: `chiron schema ${short(name)}` } }, 1);
  out(res, res.ok ? 0 : 1);
}

/**
 * Host hooks. Output is the hook JSON hosts read (`hookSpecificOutput.additionalContext` for the model, top-level
 * `systemMessage` for a warning the user sees), or nothing at all; the exit code is always 0 so a broken project can
 * never block a session from starting.
 */
async function hook(args: string[]) {
  if (args[0] === "session-start-summary") {
    // Internal: the child that `hook session-start` runs under its time budget.
    process.stdout.write(JSON.stringify(await sessionStart(defaultRuntime("hook"))) + "\n");
    process.exit(0);
  }
  if (args[0] !== "session-start") process.exit(0);
  const r = await sessionStartWithin(selfArgs(["hook", "session-start-summary"], isStandalone(import.meta.url), process.argv[1]));
  const json = {
    ...(r.warning ? { systemMessage: r.warning } : {}),
    ...(r.lines.length ? { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: r.lines.join("\n") } } : {}),
  };
  if (Object.keys(json).length) process.stdout.write(JSON.stringify(json) + "\n");
  process.exit(0);
}

main(process.argv.slice(2)).catch((e) => out({ ok: false, error: { code: "IO_ERROR", message: e instanceof Error ? e.message : String(e) } }, 1));
