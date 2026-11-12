/**
 * FSRS-6 memory model, pure math (Ye et al.; the open-spaced-repetition reference scheduler).
 * D is difficulty in [1, 10]; S is stability in days (the interval at which R falls to 0.9);
 * R is the probability of recall. Pinned against reference vectors in test/fixtures/fsrs-vectors.json.
 */

export type Grade = 1 | 2 | 3 | 4;
export const AGAIN: Grade = 1;
export const HARD: Grade = 2;
export const GOOD: Grade = 3;
export const EASY: Grade = 4;

/** FSRS-6 default weights (21 parameters). */
export const DEFAULT_W: readonly number[] = [
  0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194, 0.001, 1.8722, 0.1666, 0.796, 1.4835, 0.0614, 0.2629, 1.6483, 0.6014, 1.8729,
  0.5425, 0.0912, 0.0658, 0.1542,
];

export const S_MIN = 0.001;
export const MAX_INTERVAL_DAYS = 365;

export interface Fsrs {
  w: readonly number[];
  decay: number;
  factor: number;
}

export function model(w: readonly number[] = DEFAULT_W): Fsrs {
  if (w.length !== 21) throw new Error("FSRS-6 needs 21 weights");
  const decay = -w[20]!;
  return { w, decay, factor: 0.9 ** (1 / decay) - 1 };
}
export const DEFAULT_MODEL = model();

const clampD = (d: number) => Math.min(10, Math.max(1, d));
const clampS = (s: number) => Math.max(S_MIN, s);

/** Probability of recall after `elapsedDays` with stability `s`. */
export function retrievability(m: Fsrs, elapsedDays: number, s: number): number {
  return (1 + (m.factor * Math.max(0, elapsedDays)) / s) ** m.decay;
}

/** Days until R falls to `r` (unrounded, unbounded). */
export function intervalRaw(m: Fsrs, s: number, r: number): number {
  return (s / m.factor) * (r ** (1 / m.decay) - 1);
}

export function initialStability(m: Fsrs, g: Grade): number {
  return clampS(m.w[g - 1]!);
}

function initialDifficultyRaw(m: Fsrs, g: Grade): number {
  return m.w[4]! - Math.exp(m.w[5]! * (g - 1)) + 1;
}
export function initialDifficulty(m: Fsrs, g: Grade): number {
  return clampD(initialDifficultyRaw(m, g));
}

/** Difficulty after a review: linear damping toward 10, then mean reversion toward D0(Easy). */
export function nextDifficulty(m: Fsrs, d: number, g: Grade): number {
  const delta = -(m.w[6]! * (g - 3));
  const damped = d + ((10 - d) * delta) / 9;
  return clampD(m.w[7]! * initialDifficultyRaw(m, EASY) + (1 - m.w[7]!) * damped);
}

function recallStability(m: Fsrs, d: number, s: number, r: number, g: Grade): number {
  const hard = g === HARD ? m.w[15]! : 1;
  const easy = g === EASY ? m.w[16]! : 1;
  return s * (1 + Math.exp(m.w[8]!) * (11 - d) * s ** -m.w[9]! * (Math.exp((1 - r) * m.w[10]!) - 1) * hard * easy);
}

function forgetStability(m: Fsrs, d: number, s: number, r: number): number {
  const longTerm = m.w[11]! * d ** -m.w[12]! * ((s + 1) ** m.w[13]! - 1) * Math.exp((1 - r) * m.w[14]!);
  const shortTerm = s / Math.exp(m.w[17]! * m.w[18]!);
  return Math.min(longTerm, shortTerm);
}

/** Stability after a review on a later day, given the R at the moment of review. */
export function nextStability(m: Fsrs, d: number, s: number, r: number, g: Grade): number {
  return clampS(g === AGAIN ? forgetStability(m, d, s, r) : recallStability(m, d, s, r, g));
}

/** Stability after an extra trial on the same day (FSRS-6 short-term formula). */
export function shortTermStability(m: Fsrs, s: number, g: Grade): number {
  let inc = Math.exp(m.w[17]! * (g - 3 + m.w[18]!)) * s ** -m.w[19]!;
  if (g >= HARD) inc = Math.max(inc, 1);
  return clampS(s * inc);
}

/** 32-bit FNV-1a, for deterministic fuzz. */
export function hash32(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h >>> 0;
}

/**
 * Whole-day interval for retention `r`, with ±5% deterministic fuzz seeded by `seed`, bounded to
 * [1, min(maxDays, 365)]. The same seed and inputs always give the same interval.
 */
export function nextIntervalDays(m: Fsrs, s: number, r: number, seed: string, maxDays = MAX_INTERVAL_DAYS): number {
  const raw = intervalRaw(m, s, r);
  const jitter = raw >= 3 ? ((hash32(seed) % 1001) / 1000 - 0.5) * 0.1 : 0;
  const days = Math.round(raw * (1 + jitter));
  return Math.min(Math.max(1, Math.min(maxDays, MAX_INTERVAL_DAYS)), Math.max(1, days));
}

export interface MemoryCore {
  d: number;
  s: number;
}

/** Apply a first try of a new study day. `elapsedDays` is the real time since the previous first try. */
export function review(m: Fsrs, prev: MemoryCore | undefined, elapsedDays: number, g: Grade): MemoryCore & { r: number } {
  if (!prev) return { d: initialDifficulty(m, g), s: initialStability(m, g), r: 1 };
  const r = retrievability(m, elapsedDays, prev.s);
  let s = nextStability(m, prev.d, prev.s, r, g);
  if (g === AGAIN) s = Math.min(s, prev.s); // a lapse never raises stability
  return { d: nextDifficulty(m, prev.d, g), s, r };
}
