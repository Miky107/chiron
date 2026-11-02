// Fails when any source file exceeds the line limit.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join } from "node:path";

const LIMIT = 500;
const EXT = new Set([".ts", ".mjs", ".js"]);
const walk = (dir) =>
  readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : EXT.has(extname(n)) ? [p] : [];
  });
const over = ["src", "test", "scripts"].flatMap(walk).map((p) => [p, readFileSync(p, "utf8").split("\n").length]).filter(([, n]) => n > LIMIT);
if (over.length) {
  for (const [p, n] of over) console.error(`${p}: ${n} lines (> ${LIMIT})`);
  process.exit(1);
}
console.log("loc-check ok");
