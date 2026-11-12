import { shiftedClock, systemClock } from "./core/clock.js";
import type { Runtime } from "./storage/project.js";

export function defaultRuntime(host?: string): Runtime {
  const h = host ?? process.env["CHIRON_HOST"];
  const now = process.env["CHIRON_NOW"];
  return { clock: now ? shiftedClock(now) : systemClock, env: process.env, cwd: process.cwd(), platform: process.platform, ...(h ? { host: h } : {}) };
}
