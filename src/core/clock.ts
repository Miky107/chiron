export interface Clock {
  now(): Date;
}
export const systemClock: Clock = { now: () => new Date() };
export function fixedClock(iso: string): Clock {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) throw new Error(`invalid fixed clock: ${iso}`);
  return { now: () => new Date(d.getTime()) };
}
export const iso = (d: Date): string => d.toISOString();
