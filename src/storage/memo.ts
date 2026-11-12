import { deepFreeze } from "../core/freeze.js";
import { memoryStates, statesAt, trialsOf, type MemoryState, type StudyData, type Trial } from "../domain/memory.js";
import { progress, type CompetencyProgress } from "../domain/progress.js";

/**
 * Derived views memoized per record set (§15.2), within one process.
 *
 * The record index hands out one shared, frozen record per file version, so a load is identified by the records it
 * returned (`index_tag`). That is stricter than the index generation counter: concurrent reads cannot attribute one
 * load's records to another's state. Replaying every trial through FSRS is the expensive part of a read, and it does
 * not depend on the clock (only `r_now` does), so the replay is kept per record set plus the competencies and
 * settings it was combined with, and each call re-evaluates `r_now` and progress at its own `now`. The result is
 * exactly what an uncached computation returns at that `now`; nothing is rounded to the minute.
 */
export interface Derived { trials: Trial[]; states: Map<string, MemoryState>; progress: CompetencyProgress[] }

const keys = new WeakMap<StudyData, string>();
interface Slot { trials: Trial[]; states: Map<string, MemoryState>; at?: { now: number; views: Derived } }
const slots = new Map<string, Slot>();
/** Record sets kept at once: the current state of a few projects. Older ones are dropped first. */
const MAX_SLOTS = 4;

/** Mark `d` as the study data of one record set, identified by `key`. Data without a key is never memoized. */
export function tagStudy(d: StudyData, key: string | undefined): StudyData {
  if (key !== undefined) keys.set(d, key);
  return d;
}

/** Trials, memory states and per-competency progress of `d` at `now`, served from the memo when `d` is tagged. */
export function derivedViews(d: StudyData, now: Date): Derived {
  const key = keys.get(d);
  if (key === undefined) return compute(d, now);
  let slot = slots.get(key);
  if (!slot) {
    const trials = trialsOf(d);
    slot = { trials, states: memoryStates(d, { now }, trials) };
    slots.delete(key);
    slots.set(key, slot);
    while (slots.size > MAX_SLOTS) slots.delete(slots.keys().next().value!);
  }
  if (slot.at?.now !== now.getTime()) {
    const states = statesAt(slot.states, now);
    const rows = progress(d, undefined, { now, trials: slot.trials, states });
    for (const s of states.values()) deepFreeze(s);
    slot.at = { now: now.getTime(), views: { trials: slot.trials, states, progress: deepFreeze(rows) } };
  }
  const v = slot.at.views;
  // Fresh containers for every caller; the states and rows inside are shared and frozen.
  return { trials: v.trials, states: new Map(v.states), progress: [...v.progress] };
}

function compute(d: StudyData, now: Date): Derived {
  const trials = trialsOf(d);
  const states = memoryStates(d, { now }, trials);
  return { trials, states, progress: progress(d, undefined, { now, trials, states }) };
}

/** Drop every memoized view (tests, or after the project's settings changed in place). */
export function clearDerived(): void {
  slots.clear();
}
