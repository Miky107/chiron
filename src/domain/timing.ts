import { EASY, GOOD, HARD, type Grade } from "./fsrs.js";

/**
 * Timed practice (LEARNING_SCIENCE.md, "Speed"). A limit is optional: set on the item or activity, or passed with the
 * attempt or review. Work is over time only when both a measured time and a limit exist and the time is strictly greater.
 * No limit or no measurement is never slow, so untimed practice behaves exactly as before.
 */
export function isOverTime(elapsed_s: number | undefined, limit_s: number | undefined): boolean {
  return elapsed_s !== undefined && limit_s !== undefined && elapsed_s > limit_s;
}

/** The first limit given, in the order input, item, activity. */
export const limitOf = (...limits: (number | undefined)[]): number | undefined => limits.find((l) => l !== undefined);

/**
 * The conservative rule: a correct but over-time answer is graded at most Hard, never Good or Easy. It only ever lowers
 * a Good or Easy grade to Hard: a wrong answer stays Again, an already weaker grade is kept, and mastery conditions
 * (first tries, unaided, transfer) are not changed by speed.
 */
export function slowCap(grade: Grade, over: boolean | undefined): Grade {
  return over && (grade === GOOD || grade === EASY) ? HARD : grade;
}
