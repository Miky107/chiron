// Fails when any source file exceeds the line limit: code and tests in src/, test/ and scripts/, and every file in bin/
// (the launcher is a shell script without an extension).
import { readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join } from "node:path";

const LIMIT = 500;
const EXT = new Set([".ts", ".mjs", ".js"]);
/** Folder -> which files in it count. */
const ROOTS = { src: (n) => EXT.has(extname(n)), test: (n) => EXT.has(extname(n)), scripts: (n) => EXT.has(extname(n)), bin: () => true };
const walk = (dir, counts) =>
  readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p, counts) : counts(n) ? [p] : [];
  });
const over = Object.entries(ROOTS).flatMap(([dir, counts]) => walk(dir, counts))
  .map((p) => [p, readFileSync(p, "utf8").split("\n").length]).filter(([, n]) => n > LIMIT);
if (over.length) {
  for (const [p, n] of over) console.error(`${p}: ${n} lines (> ${LIMIT})`);
  process.exit(1);
}
console.log("loc-check ok");
