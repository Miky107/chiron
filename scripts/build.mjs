import { build } from "esbuild";
import { readFileSync, writeFileSync } from "node:fs";
import { initializeAnswer } from "./initialize-answer.mjs";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
// Runs before any bundled code: an old Node gets a one-line cause on stderr instead of a bare CONNECTION_CLOSED.
const guard = "if (Number(process.versions.node.split('.')[0]) < 22) { process.stderr.write('chiron: Node.js 22 or newer is required (found ' + process.versions.node + ')\\n'); process.exit(1); }";
const common = {
  bundle: true,
  platform: "node",
  target: "node20",
  format: "esm",
  define: { __CHIRON_VERSION__: JSON.stringify(pkg.version) },
  banner: { js: guard + "\nimport { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  legalComments: "none",
  logLevel: "warning",
};
await build({ ...common, entryPoints: ["src/server.ts"], outfile: "server/main.js" });
await build({ ...common, entryPoints: ["src/cli.ts"], outfile: "cli/chiron.js", banner: { js: "#!/usr/bin/env node\n" + common.banner.js } });
// bin/chiron answers initialize with this while a first start downloads the binary (no Node on the machine).
writeFileSync("server/initialize.txt", await initializeAnswer("server/main.js"));
console.log(`built chiron ${pkg.version}`);
