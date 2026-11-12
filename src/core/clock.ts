export interface Clock {
  now(): Date;
  /** Set when the clock was moved off real time (CHIRON_NOW), so status and doctor can say so. */
  simulated?: string;
}
export const systemClock: Clock = { now: () => new Date() };
export function fixedClock(iso: string): Clock {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) throw new Error(`invalid fixed clock: ${iso}`);
  return { now: () => new Date(d.getTime()) };
}
/**
 * A clock that starts at `start` and then runs at real speed, for black-box runs that simulate later days
 * (CHIRON_NOW). Records written under it carry the simulated time, so use it only on throwaway projects.
 */
export function shiftedClock(start: string, real: () => number = Date.now): Clock {
  const t = Date.parse(start);
  if (Number.isNaN(t)) throw new Error(`invalid CHIRON_NOW: ${start} (use an ISO time such as 2026-01-05T09:00:00Z)`);
  const origin = real();
  return { now: () => new Date(t + (real() - origin)), simulated: new Date(t).toISOString() };
}
export const iso = (d: Date): string => d.toISOString();
