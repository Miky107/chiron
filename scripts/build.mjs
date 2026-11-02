import { build } from "esbuild";
import { readFileSync } from "node:fs";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const common = {
  bundle: true,
  platform: "node",
  target: "node20",
  format: "esm",
  define: { __CHIRON_VERSION__: JSON.stringify(pkg.version) },
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  legalComments: "none",
  logLevel: "warning",
};
await build({ ...common, entryPoints: ["src/server.ts"], outfile: "server/main.js" });
await build({ ...common, entryPoints: ["src/cli.ts"], outfile: "cli/chiron.js", banner: { js: "#!/usr/bin/env node\n" + common.banner.js } });
console.log(`built chiron ${pkg.version}`);
