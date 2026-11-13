import { describe, expect, it } from "vitest";
import { AGAIN, EASY, GOOD, HARD } from "../src/domain/fsrs.js";
import { band, failedCompetencies, memoryStates, reviewGrade, studyDay, trialsOf, type StudyData } from "../src/domain/memory.js";
import { acquire, act, asm, at, attempt, goal, item, now, rev, study } from "./helpers/fixtures.js";

const DAY = 86_400_000;
const state = (d: StudyData, day: number, unit = "c") => memoryStates(d, { now: now(day) }).get(unit)!;
const dueIn = (d: StudyData, day: number, unit = "c") => {
  const s = state(d, day, unit);
  return (Date.parse(s.due_at!) - Date.parse(s.last_first_try_at!)) / DAY;
};

describe("study day", () => {
  it("belongs to the previous day before day_starts_at, in the learner's timezone", () => {
    expect(studyDay(Date.parse("2026-01-06T02:00:00Z"))).toBe("2026-01-05");
    expect(studyDay(Date.parse("2026-01-06T05:00:00Z"))).toBe("2026-01-06");
    expect(studyDay(Date.parse("2026-01-06T05:00:00Z"), { timezone: "America/New_York" })).toBe("2026-01-05");
    expect(studyDay(Date.parse("2026-01-06T00:30:00Z"), { day_starts_at: "00:00" })).toBe("2026-01-06");
  });
});

describe("grading (§9.2)", () => {
  const r = (over: Parameters<typeof rev>[2], outcome: "recalled" | "partial" | "forgot" = "recalled") => reviewGrade(rev(at(0), outcome, over));
  it("maps outcomes, hint rungs, low confidence and accepted Easy", () => {
    expect(r({}, "forgot")).toBe(AGAIN);
    expect(r({ hint_rung: 3 })).toBe(AGAIN);
    expect(r({ assistance: "generated" })).toBe(AGAIN);
    expect(r({}, "partial")).toBe(HARD);
    expect(r({ hint_rung: 2, assistance: "hint" })).toBe(HARD);
    expect(r({ confidence_pct: 30 })).toBe(HARD);
    expect(r({})).toBe(GOOD);
    expect(r({ easy_accepted: true, confidence_pct: 90 })).toBe(EASY);
    expect(r({ easy_accepted: true, confidence_pct: 60 })).toBe(GOOD);
  });
});

describe("memory states", () => {
  it("does not count a unit as acquired until three spaced correct trials", () => {
    const two = study({ reviews: acquire(0).slice(0, 2) });
    expect(state(two, 0).status).toBe("learning");
    const crammed = study({ reviews: [0, 0.5, 1].map((m) => rev(at(0, m), "recalled", { session_id: "ses_x" })) });
    expect(state(crammed, 0).status).toBe("learning");
    expect(state(study({ reviews: acquire(0) }), 0).status).toBe("acquired");
  });

  it("schedules a unit acquired today for tomorrow at the earliest, and the interval after a first success 2-5 days", () => {
    const d = study({ reviews: acquire(0) });
    const s = state(d, 0);
    expect(Date.parse(s.due_at!) - Date.parse(s.acquired_at!)).toBeGreaterThanOrEqual(DAY);
    const gap = dueIn(d, 0);
    expect(gap).toBeGreaterThanOrEqual(2);
    expect(gap).toBeLessThanOrEqual(5);
  });

  it("acquires through an unaided full-problem assessment", () => {
    const a = act();
    expect(state(study({ activities: [a], assessments: [asm(a, at(0))] }), 0).status).toBe("acquired");
  });

  it("does not acquire from an assessment of a same-day retry", () => {
    const a = act();
    const retry = attempt(a, at(0, 30), { first_try: false });
    const s = state(study({ activities: [a], attempts: [retry], assessments: [asm(a, at(0, 31), { attempt_ids: [retry.id] })] }), 0);
    expect(s.status).toBe("learning");
  });

  it("caps intervals before a goal date", () => {
    const reviews = [...acquire(0), ...[1, 4, 12].map((d) => rev(at(d), "recalled", { easy_accepted: true, confidence_pct: 95 }))];
    const free = dueIn(study({ reviews }), 12);
    const capped = study({ reviews, goals: [goal({ target_date: "2026-01-27" })] });
    const s = state(capped, 12);
    expect(s.deadline_capped).toBe(true);
    expect(Date.parse(s.due_at!)).toBeLessThanOrEqual(Date.parse("2026-01-25T00:00:00Z"));
    expect(dueIn(capped, 12)).toBeLessThan(free);
  });

  it("uses the higher retention of goals sharing the unit, ignoring superseded goals", () => {
    const g = goal({ desired_retention: 0.8 });
    const g2 = goal({ desired_retention: 0.95, supersedes: g.id });
    expect(state(study({ reviews: acquire(0), goals: [g] }), 0).desired_retention).toBe(0.8);
    expect(state(study({ reviews: acquire(0), goals: [g, g2] }), 0).desired_retention).toBe(0.95);
  });

  it("requeues a failed unit until it is recalled, and only the first try changes stability", () => {
    const base = [...acquire(0), rev(at(3), "forgot", { session_id: "ses_r" })];
    const failed = state(study({ reviews: base }), 3);
    expect(failed.requeue_sessions).toEqual(["ses_r"]);
    expect(failed.lapsed).toBe(true);
    expect(failed.lapses).toBe(1);
    const recalled = state(study({ reviews: [...base, rev(at(3, 10), "recalled", { session_id: "ses_r" })] }), 3);
    expect(recalled.requeue_sessions).toEqual([]);
    expect(recalled.first_tries).toBe(failed.first_tries);
    // A same-day success after a failure grows S once, by the short-term formula only.
    expect(recalled.s!).toBeGreaterThanOrEqual(failed.s!);
    const again = state(study({ reviews: [...base, rev(at(3, 10), "recalled", { session_id: "ses_r" }), rev(at(3, 20), "recalled", { session_id: "ses_r" })] }), 3);
    expect(again.s).toBe(recalled.s);
    // The lapse clears only with an unaided first-try success on a later day.
    expect(recalled.lapsed).toBe(true);
    expect(state(study({ reviews: [...base, rev(at(5), "recalled")] }), 5).lapsed).toBe(false);
  });

  it("uses the actual delay, not the scheduled one (bug 10)", () => {
    const early = state(study({ reviews: [...acquire(0), rev(at(2), "recalled")] }), 2).s!;
    const late = state(study({ reviews: [...acquire(0), rev(at(9), "recalled")] }), 9).s!;
    expect(late).toBeGreaterThan(early);
  });

  it("is retained after a delayed success and durable only after three relearning days and a 7-day delay", () => {
    const retained = state(study({ reviews: [...acquire(0), rev(at(2), "recalled")] }), 2);
    expect(retained.status).toBe("retained");
    const two = [...acquire(0), rev(at(2), "recalled"), rev(at(10), "recalled")];
    expect(state(study({ reviews: two }), 10).status).toBe("retained");
    const three = [...two, rev(at(20), "recalled")];
    const s = state(study({ reviews: three }), 20);
    expect(s.relearn_days).toBe(3);
    expect(s.status).toBe("durable");
    const quick = [...acquire(0), rev(at(1), "recalled"), rev(at(2), "recalled"), rev(at(3), "recalled")];
    expect(state(study({ reviews: quick }), 3).status).toBe("retained");
  });

  it("feeds an own-schedule item to its competency without counting it as a first try", () => {
    const it2 = item({ schedule: "own" });
    const d = study({ items: [it2], reviews: [rev(at(0), "recalled", { item_id: it2.id })] });
    const ms = memoryStates(d, { now: now(0) });
    expect(ms.get(it2.id)!.first_tries).toBe(1);
    expect(ms.get("c")!.first_tries).toBe(0);
    expect(ms.get("c")!.trials).toBe(1);
  });
});

describe("attributed failures (bug 2)", () => {
  it("lapses only attributed competencies of multi-competency work", () => {
    expect(failedCompetencies({ failed_competencies: ["b"], misconceptions: [] }, ["a", "b"])).toEqual(["b"]);
    expect(failedCompetencies({ misconceptions: [{ tag: "x", description: "d", competency: "a" }] }, ["a", "b"])).toEqual(["a"]);
    expect(failedCompetencies({ misconceptions: [] }, ["a", "b"])).toEqual([]);
    expect(failedCompetencies({ misconceptions: [] }, ["a"])).toEqual(["a"]);
  });
  it("produces Again trials only for the attributed competency", () => {
    const a = act({ competencies: ["a", "b"] });
    const t = trialsOf(study({ activities: [a], assessments: [asm(a, at(0), { outcome: "does_not_meet", failed_competencies: ["b"] })] }));
    expect(t.map((x) => [x.unit, x.grade])).toEqual([["b", AGAIN]]);
  });
  it("grades assessed work by the highest hint rung of the cited attempts", () => {
    const a = act();
    const at1 = attempt(a, at(0), { hint_max_rung: 2 });
    const t = trialsOf(study({ activities: [a], attempts: [at1], assessments: [asm(a, at(0, 5), { attempt_ids: [at1.id] })] }));
    expect(t[0]!.grade).toBe(HARD);
    expect(t[0]!.unaided).toBe(false);
  });
});

describe("success band", () => {
  it("is unknown under five first tries and low below 70%", () => {
    const reviews = Array.from({ length: 6 }, (_, i) => rev(at(i), i % 2 ? "forgot" : "recalled"));
    const d = study({ reviews });
    const trials = trialsOf(d);
    memoryStates(d, { now: now(6) }, trials);
    expect(band(trials.slice(0, 4)).state).toBe("unknown");
    expect(band(trials)).toMatchObject({ state: "low", n: 6, first_try_success: 0.5 });
  });
  // G3: a calibrated scheduler at retention r produces about r success, which must read as in band, not too easy.
  const firsts = (n: number, correct: number) => {
    const reviews = Array.from({ length: n }, (_, i) => rev(at(i), i < correct ? "recalled" : "forgot"));
    const d = study({ reviews });
    const trials = trialsOf(d);
    memoryStates(d, { now: now(n) }, trials);
    return trials;
  };
  it("centres on the retention target: 90% success at r 0.9 is in band", () => {
    expect(band(firsts(20, 18), 0.9)).toMatchObject({ state: "in_band", target: 0.9 });
    expect(band(firsts(20, 19), 0.9).state).toBe("in_band");
  });
  it("calls work too easy only when the lower confidence bound clears the target, over at least 20 first tries", () => {
    expect(band(firsts(20, 20), 0.9).state).toBe("high");
    expect(band(firsts(19, 19), 0.9).state).toBe("in_band");
    expect(band(firsts(20, 19), 0.8).state).toBe("high");
  });
  it("is low below the target minus 0.15", () => {
    expect(band(firsts(20, 15), 0.9).state).toBe("in_band");
    expect(band(firsts(20, 14), 0.9).state).toBe("low");
    expect(band(firsts(20, 14), 0.8).state).toBe("in_band");
  });
});

describe("implicit credit through prerequisites (FIRe, §9.7)", () => {
  const comps = { a: { name: "a", prerequisites: [], importance: "core", confusable_with: [], external_refs: [] }, b: { name: "b", prerequisites: ["a"], importance: "core", confusable_with: [], external_refs: [] } } as unknown as StudyData["competencies"];
  const base = (extra: StudyData["reviews"]) => study({ competencies: comps, reviews: [...acquire(0, "a"), ...acquire(1, "b"), ...extra] });
  const a = (d: StudyData, w?: number) => memoryStates(d, { now: now(6), ...(w !== undefined ? { encompass: w } : {}) }).get("a")!;

  it("an unaided first-try recall of a dependent gives its prerequisite fractional, implicit credit", () => {
    const d = base([rev(at(5), "recalled", { competency: "b" })]);
    const off = a(d, 0);
    const on = a(d);
    // b's own acquisition on day 1 already exercised a once; day 5 adds one more.
    expect(a(base([])).implicit_credits).toBe(1);
    expect(on.implicit_credits).toBe(2);
    expect(off.implicit_credits).toBe(0);
    expect(on.s!).toBeGreaterThan(off.s!);
    expect(Date.parse(on.due_at!)).toBeGreaterThan(Date.parse(off.due_at!));
    // Implicit: no first try, no relearning day, no retention claim, and the review clock is not reset.
    expect(on).toMatchObject({ first_tries: off.first_tries, relearn_days: off.relearn_days, retained: off.retained, last_first_try_at: off.last_first_try_at });
    // Bounded: at most a full Good review's stability.
    const full = memoryStates(base([rev(at(5), "recalled", { competency: "a" })]), { now: now(6) }).get("a")!;
    expect(on.s!).toBeLessThan(full.s!);
  });
  it("decays over consecutive implicit credits and gives none for aided, failed or same-day work", () => {
    const one = a(base([rev(at(5), "recalled", { competency: "b" })]));
    const two = a(base([rev(at(5), "recalled", { competency: "b" }), rev(at(5.5), "recalled", { competency: "b" })]));
    expect(two.implicit_credits).toBe(2); // same study day: one credit
    const later = memoryStates(base([rev(at(3), "recalled", { competency: "b" }), rev(at(5), "recalled", { competency: "b" })]), { now: now(6) }).get("a")!;
    expect(later.implicit_credits).toBe(3);
    const after = (x: typeof later, y: typeof later) => Date.parse(x.due_at!) - Date.parse(y.due_at!);
    expect(after(later, one)).toBeGreaterThan(0);
    const aided = a(base([rev(at(5), "recalled", { competency: "b", hint_rung: 2 })]));
    expect(aided.implicit_credits).toBe(1);
    expect(one.s!).toBeGreaterThan(aided.s!);
  });
  it("a failed first try on a dependent pulls its prerequisite's check forward to the next day", () => {
    const failed = a(base([rev(at(5), "forgot", { competency: "b" })]));
    expect(failed.implicit_credits).toBe(1);
    expect(Date.parse(failed.due_at!)).toBeLessThanOrEqual(Date.parse(at(6)));
    expect(failed.suspect_since).toBe(at(5));
  });
});

describe("predicted recall and transfer on each trial", () => {
  it("stamps the recall the model predicted on a counted trial a day or more after the last one", () => {
    const d = study({ reviews: [...acquire(0), rev(at(3), "recalled"), rev(at(3, 5), "recalled"), rev(at(3, 600), "recalled")] });
    const trials = trialsOf(d);
    memoryStates(d, { now: now(4) }, trials);
    const later = trials.filter((t) => t.day >= "2026-01-08");
    expect(trials.filter((t) => t.day < "2026-01-08").every((t) => t.r_pred === undefined)).toBe(true);
    expect(later[0]!.counted).toBe(true);
    expect(later[0]!.r_pred).toBeGreaterThan(0.5);
    expect(later[0]!.r_pred).toBeLessThan(1);
    expect(later.slice(1).every((t) => t.r_pred === undefined)).toBe(true);
  });

  it("marks a trial on a near or far item, or flagged as a transfer probe", () => {
    const far = item({ transfer_distance: "far" });
    const same = item();
    const d = study({ items: [far, same], reviews: [rev(at(0), "recalled", { item_id: far.id }), rev(at(1), "forgot", { item_id: same.id, transfer_probe: true }), rev(at(2), "recalled", { item_id: same.id })] });
    expect(trialsOf(d).map((t) => t.transfer)).toEqual([{ distance: "far", probe: false }, { distance: "same", probe: true }, undefined]);
  });
});
