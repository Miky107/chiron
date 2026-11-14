/**
 * The learner's time zone decides where a study day starts and which weekday it is. Setup never waits on a question
 * for it: a zone the learner names wins, otherwise the zone of the computer the learner works on is recorded and
 * reported so the learner can correct it (chiron_project_settings).
 */
export type ZoneSource = "given" | "detected" | "default";

/** True for a zone name the runtime knows (IANA, e.g. Europe/Madrid, or UTC). */
export function isZone(zone: string | undefined): zone is string {
  if (!zone) return false;
  try { new Intl.DateTimeFormat("en", { timeZone: zone }); return true; } catch { return false; }
}

const hostZone = (): string | undefined => {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return undefined; }
};

/** The zone to record when none was given: TZ from the environment (`:Zone` form too), then the host's, then UTC. */
export function detectTimezone(env: NodeJS.ProcessEnv, host: () => string | undefined = hostZone): { timezone: string; source: ZoneSource } {
  const found = [env["TZ"]?.replace(/^:/, ""), host()].find(isZone);
  return found ? { timezone: found, source: "detected" } : { timezone: "UTC", source: "default" };
}
