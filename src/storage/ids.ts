import { randomBytes } from "node:crypto";
import type { Clock } from "../core/clock.js";

export const PREFIX = {
  project: "chpr", activity: "chact", attempt: "chat", assessment: "chas", review: "chrv", rediscovery: "chrd",
  goal: "gol", session: "ses", item: "itm", hint: "hnt", evidence: "evd", lab: "lab",
} as const;

/** Time-sortable id: prefix + base36 millisecond clock (9 chars) + 6 random chars. */
export function newId(prefix: string, clock: Clock): string {
  const t = clock.now().getTime().toString(36).padStart(9, "0");
  const r = [...randomBytes(6)].map((b) => (b % 36).toString(36)).join("");
  return `${prefix}_${t}${r}`;
}
