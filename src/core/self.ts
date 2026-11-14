import * as path from "node:path";
import { fileURLToPath } from "node:url";

// Where this process came from. Chiron runs either as bundled JavaScript under Node (server/main.js, cli/chiron.js)
// or as a standalone executable built with `bun build --compile`, whose modules live in a virtual `$bunfs` folder.

/** True inside a `bun build --compile` executable: its entry module is served from the embedded `$bunfs` folder. */
export const isStandalone = (moduleUrl: string): boolean => moduleUrl.includes("/$bunfs/") || moduleUrl.includes("~BUN");

/** Arguments that start this same program again with `args`: Node needs its entry script, a standalone binary does not. */
export const selfArgs = (args: string[], standalone: boolean, entry: string | undefined): string[] =>
  standalone || !entry ? args : [entry, ...args];

/**
 * The plugin folder (the one holding bin/, server/ and cli/). The launcher names it in CHIRON_PLUGIN_ROOT; otherwise it
 * is the parent of the bundle's own folder, which a standalone binary does not have on disk.
 */
export const pluginRootOf = (moduleUrl: string, env: Record<string, string | undefined>): string | undefined =>
  env["CHIRON_PLUGIN_ROOT"] || (isStandalone(moduleUrl) ? undefined : path.resolve(fileURLToPath(new URL("..", moduleUrl))));
