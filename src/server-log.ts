import * as path from "node:path";
import { configDirOf, type Runtime } from "./storage/project.js";

/** Where MCP start-up problems are written: the host's plugin data dir, else Chiron's config dir. */
export function logPath(rt: Pick<Runtime, "env" | "configDir">): string {
  const dir = rt.env["CLAUDE_PLUGIN_DATA"] || rt.env["PLUGIN_DATA"] || configDirOf(rt);
  return path.join(dir, "server.log");
}
