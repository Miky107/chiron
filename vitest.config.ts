import { defineConfig } from "vitest/config";
import { readFileSync } from "node:fs";

const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));
export default defineConfig({
  define: { __CHIRON_VERSION__: JSON.stringify(pkg.version) },
  test: { include: ["test/**/*.test.ts"], testTimeout: 30_000, fileParallelism: true },
});
