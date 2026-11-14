# Design: the Chiron learning engine

Status: proposal for the versions after 0.1.0. Written 2026-11-12. Evidence base: `docs/research/learning-science.md`, cited below as "digest §n".

Chiron 0.1.0 records honest evidence well. It records attempts, hashed files and capped assessments, and derives progress from them. It does not yet organize study. There are no goals, sessions, plan, item bank, real scheduler, calibration curve or hint ladder that the server can see.

This design turns Chiron into a learning engine. The engine decides what the learner should do next and why. It makes the learner do the work. It measures only what lasts.

## 1. Scope, constraints and non-goals

### Constraints that hold throughout

- **TypeScript stays.** It runs on Node ≥ 22, ESM, zod, an esbuild bundle and the MCP stdio server. The audit found no defect that a language change would fix. The real deployment risk is a missing or old Node on the host, which can make the server exit before the handshake and show up as `CONNECTION_CLOSED`. That risk is handled by a launcher check and `chiron doctor` (§15.4), not by a rewrite.
- **Chiron stays independent.**
  - It names no other tool, repository or user path in source, skills, agents, manifests, README or docs.
  - Integration goes only through neutral surfaces: environment variables, the registry, an event export, and opaque `external_refs`.
  - A composing workspace (a "host") may wire Chiron to other tools. Chiron never knows about them.
- **State is plain files** under `<project>/.chiron/`, written append-only, atomically and under a lock. Every derived view, including progress, the schedule and the plan, is a pure function of those records and the clock. Derived state can always be rebuilt.
- **Chiron never executes learner code.** It detects toolchains and returns commands. The agent runs them and records the result as a check.
- **No fixtures or test runs in any learner project.** Tests use OS temp directories only.
- **The 500-line limit per source file still applies.**

### Non-goals

- Points, badges, streaks or leaderboards.
- Learning-style matching.
- General "brain training" claims.
- A graphical interface.
- Cloud sync. The project folder is the unit of sync, and git or any file sync works.
- Fitting personal scheduler weights before there is enough data (§9.6).

## 2. Decisions at a glance

| Topic | Decision |
| --- | --- |
| Study model | Goal → competency map → diagnostic → plan → sessions → attempts → assessment → review. |
| Memory unit | By default, the competency. A probe item (fact, definition, statement) may opt into its own schedule. |
| Scheduler | FSRS-6 with default weights, desired retention 0.90, and a successive-relearning criterion on top. Gaps are capped by goal deadlines. |
| Planner | Ranks candidates under hard constraints (§7.2). Output is `next`, `today` or `week`. Every item carries a rule id and a reason. |
| Hints | A five-rung ladder (L0–L4). Hints are recorded server-side, so assistance labels survive compaction. Revealing an answer requires a recorded attempt. |
| Confidence | Stored as 0–100. The 0.1.0 enum maps to it (low=30, medium=60, high=90). |
| Mastery | Independence, a durable relearning record (3 sessions), 2 spaced unaided successes including an unseen transfer variant, and no open misconception in that competency. |
| Progress | Honest: a timeline with deltas, adherence to the learner's own plan, and no streaks. |
| Labs | Agent-placed exercise directories. Hidden tests and the reference live under `.chiron/labs/`. Chiron detects the toolchain and the agent runs the tests. |
| Evidence | PDF, images and notebooks are added as hashed evidence. An optional transcription is labeled with its fidelity. |
| Project resolution | Explicit `project_root`, then explicit alias, then `CHIRON_PROJECT_ROOT`, then the registry `default`, then cwd discovery (CLI only). Init is idempotent. |
| Tools | 28 MCP tools. `review_queue` and `export_summary` become aliases deprecated for one minor version (removed in 0.4.0). |
| Skills | 6, down from 8: start, plan, learn, practice, review, assess. The tutor contract is embedded in each skill at build time. |
| Agents | `assessor` (read-only, plus an inline fallback for hosts without subagents) and an optional `item-author`. No tutor subagent. |
| Hooks | One SessionStart line stating facts (reviews due, goal date). It always exits 0. |

## 3. What changes, and why

This table maps the audit's scorecard to the parts of this design that close each gap.

| Gap in 0.1.0 | Closed by |
| --- | --- |
| No goals, dates, budgets, sessions or plan | §5, §7 |
| Fixed review ladder that ignores the actual delay; one success counts as retention | §9 |
| No item or probe bank, so the variety of probes cannot be checked | §4.3, §10 |
| Interleaving exists only in skill prose | §7.5 |
| Three-level confidence and no curve | §11 |
| A hint count, but no rung and no bottom-out detection | §8 |
| No motivation support; no honest timeline | §14 |
| Triggers depend on the word "Chiron"; the tutor skill rarely loads | §17 |
| 14 correctness bugs | §18 |

## 4. Data model

### 4.1 Layout

```
<project>/.chiron/
  project.yaml            # unchanged; adds settings (§4.6)
  competencies.yaml       # unchanged shape; adds importance, confusable_with, external_refs
  .gitattributes          # written by init: "*.jsonl merge=union"
  goals/       gol_*.yaml   (revisions: one file per revision, latest wins)
  sessions/    ses_*.yaml   (start record; end appended as ses_*.end.<id>.yaml)
  items/       itm_*.yaml   (probe bank; revisions via supersedes)
  activities/  act_*.yaml   (+ act_*.close.<id>.yaml for close/abandon)
  attempts/    att_*.yaml   (+ att_*.supersede.<id>.yaml)
  hints/       hnt_*.yaml
  evidence/    evd_*.yaml
  assessments/ asm_*.yaml
  reviews/     rev_*.yaml
  rediscoveries/ rdc_*.yaml
  labs/        lab_<id>/{lab.yaml, hidden/, reference/}
  audit/       YYYY-MM.jsonl  (monthly rotation; replaces the single audit.jsonl)
  snapshots/   (opt-in, size-capped, §15.3)
  cache/       (gitignored; index, §15.2)
```

Every file is immutable once written. A change is a new record that points at the old one, through `supersedes`, `.close` or `.end`. Two hosts writing to the same project only create files with distinct IDs, so a union of the two directories is always a valid project.

### 4.2 New identifiers

New ID prefixes, following the existing `recordId` pattern:

| Prefix | Record |
| --- | --- |
| `gol_` | goal |
| `ses_` | session |
| `itm_` | item |
| `hnt_` | hint |
| `evd_` | evidence |
| `lab_` | lab |

### 4.3 Records

The shapes below are zod-style. Every field not shown keeps its 0.1.0 meaning.

```ts
const externalRef = z.object({
  system: z.string().min(1).max(60),   // opaque to Chiron
  id: z.string().min(1).max(200),
  url: z.string().max(500).optional(),
}).strict();

// competencies.yaml entry (additive)
competency = {
  name, description?, prerequisites: slug[],
  importance: z.enum(["core", "supporting", "optional"]).default("supporting"),
  confusable_with: z.array(slug).default([]),  // interleaving partners (§7.5)
  external_refs: z.array(externalRef).default([]),
}

goal = z.object({
  schema: z.literal("chiron.goal/1"), id, project_id,
  title: z.string().min(1).max(300),
  competencies: z.array(slug).min(1),
  target_date: isoDate.optional(),                // exam or deadline, learner's calendar day
  desired_retention: z.number().min(0.8).max(0.95).default(0.9),
  weekly_budget_min: z.number().int().min(10).max(3000).optional(),
  daily_budget_min: z.number().int().min(5).max(600).default(20),
  study_days: z.array(z.enum(["mon","tue","wed","thu","fri","sat","sun"])).optional(),
  intention: z.object({ when: z.string().max(200), where: z.string().max(200).optional() }).strict().optional(),
  status: z.enum(["active", "paused", "done", "abandoned"]).default("active"),
  supersedes: recordId.optional(),
  created_at,
}).strict();

session = z.object({
  schema: z.literal("chiron.session/1"), id, project_id,
  goal_id: recordId.optional(), host: z.string().max(60).optional(),
  started_at, planned_min: z.number().int().optional(),
  plan_digest: sha256Hex.optional(),               // hash of the plan shown at start
}).strict();
sessionEnd = z.object({
  schema: z.literal("chiron.session_end/1"), session_id, ended_at,
  minutes: z.number().int().min(0),
  end_reason: z.enum(["done", "budget", "learner_stopped", "interrupted", "inferred"]),
  next_intention: z.object({ when: z.string().max(200), where: z.string().max(200).optional() }).strict().optional(),
  learner_share: z.number().min(0).max(1).optional(), // share of content the learner produced (ICAP check, §8.5)
  note: z.string().max(2000).optional(),
}).strict();

item = z.object({
  schema: z.literal("chiron.item/1"), id, project_id,
  competency: slug,
  kind: z.enum(ITEM_KINDS),                         // §4.4
  prompt: z.string().min(1).max(8000), prompt_file: z.string().max(512).optional(),
  family: z.string().max(80).optional(),            // variants of the same underlying task share a family
  surface: z.array(z.string().max(40)).max(10).default([]), // context tags: "finance", "python", "matrix-notation"
  transfer_distance: z.enum(["same", "near", "far"]).default("same"),
  scaffold: z.enum(SCAFFOLDS).default("full_problem"),
  check: z.discriminatedUnion("mode", [
    z.object({ mode: z.literal("exact"), answer: z.string(), normalize: z.enum(["none","trim","casefold","whitespace"]).default("trim") }),
    z.object({ mode: z.literal("numeric"), answer: z.number(), tolerance: z.number().nonnegative() }),
    z.object({ mode: z.literal("choice"), options: z.array(z.string()).min(2), correct: z.array(z.number().int()).min(1) }),
    z.object({ mode: z.literal("order"), lines: z.array(z.string()).min(2), distractors: z.array(z.string()).default([]) }), // Parsons
    z.object({ mode: z.literal("tests"), lab_id: recordId }),
    z.object({ mode: z.literal("rubric"), key_ideas: z.array(z.string().max(500)).min(1), reference: z.string().max(8000).optional() }),
  ]),
  schedule: z.enum(["competency", "own"]).default("competency"), // §9.1
  est_minutes: z.number().min(0.5).max(120).optional(),
  author: z.enum(["learner", "agent", "imported"]),
  vetted: z.boolean().default(false),               // reference checked mechanically or by a human
  sources: z.array(sourceRef).default([]),
  external_refs: z.array(externalRef).default([]),
  supersedes: recordId.optional(), retired: z.boolean().default(false),
  created_at,
}).strict();

attemptV2 = attempt.extend({                         // schema "chiron.attempt/2"; v1 still read
  session_id: recordId.optional(),
  item_id: recordId.optional(),
  mode: z.enum(["recall", "recognition", "production", "code", "proof", "explain", "predict"]).optional(),
  icap: z.enum(["passive", "active", "constructive", "interactive"]).optional(),
  first_try: z.boolean().default(true),             // false for requeued tries in the same session
  hint: z.object({
    max_rung: z.number().int().min(0).max(4),
    hint_ids: z.array(recordId).default([]),
    bottom_out: z.boolean().default(false),
  }).strict().optional(),
  confidence_pct: z.number().int().min(0).max(100).optional(), // before feedback
  duration_s: z.number().int().min(0).max(86400).optional(),
}).strict();

hint = z.object({
  schema: z.literal("chiron.hint/1"), id, project_id,
  session_id: recordId.optional(), activity_id: recordId.optional(), item_id: recordId.optional(),
  rung: z.number().int().min(0).max(4),
  requested_by: z.enum(["learner", "agent"]),
  after_attempt: z.boolean(),                       // the learner had committed something first
  summary: z.string().min(1).max(1000),             // what was said, briefly; never the full answer text
  given_at,
}).strict();

reviewV2 = review.extend({                           // schema "chiron.review/2"
  session_id: recordId.optional(), item_id: recordId.optional(),
  trial: z.number().int().min(1).max(20).default(1), // 1 = first try that day
  confidence_pct: z.number().int().min(0).max(100).optional(),
  hint_rung: z.number().int().min(0).max(4).default(0),
  latency_s: z.number().int().min(0).optional(),
  method_chosen: slug.optional(),                   // for interleaved items: which competency the learner said applies
}).strict();

evidence = z.object({
  schema: z.literal("chiron.evidence/1"), id, project_id,
  kind: z.enum(["pdf", "image", "notebook", "text", "audio", "other"]),
  artifact: artifactRef,
  attempt_id: recordId.optional(), activity_id: recordId.optional(),
  pages: z.number().int().min(1).optional(),
  transcription: z.object({
    text: z.string().max(20000),
    by: z.enum(["agent", "learner", "tool"]),
    fidelity: z.enum(["verbatim", "partial", "summary"]),
    unreadable_regions: z.array(z.string().max(200)).default([]),
  }).strict().optional(),
  created_at,
}).strict();

activityClose = z.object({ schema: z.literal("chiron.activity_close/1"), activity_id, status: z.enum(["completed", "abandoned", "superseded"]), reason: z.string().max(1000), replaced_by: recordId.optional(), closed_at }).strict();
attemptSupersede = z.object({ schema: z.literal("chiron.attempt_supersede/1"), attempt_id, reason: z.enum(["entered_in_error", "wrong_assistance_label", "wrong_files", "duplicate"]), replacement_id: recordId.optional(), note: z.string().max(1000).optional(), created_at }).strict();
```

The activity record gains these fields:

- `item_ids` (optional);
- `icap` (optional);
- `lab_id` (optional);
- `uncategorized: boolean`, used for bug 7, see §18;
- `external_refs`.

### 4.4 Item kinds

```ts
ITEM_KINDS = [
  // general
  "recall", "short_answer", "explain_why", "prequestion", "compare_cases", "method_id",
  // code (§12)
  "predict_output", "trace", "parsons", "fill_gap", "modify", "write_to_tests", "kata", "debug",
  // math and proof (§13)
  "definition", "statement", "key_idea", "proof_reconstruction", "proof_validation", "compare_methods", "problem",
]
```

### 4.5 Derived state

There is one pure function per view. Each takes `Data` and `now`.

| Function | Returns |
| --- | --- |
| `memoryState(unit)` | `{D, S, last_review_at, R_now, due_at, lapses, acquired_at, relearn_sessions}` (§9) |
| `expertise(competency)` | `novice \| intermediate \| advanced`, from level, scaffold history and recent first-try success (§7.4) |
| `mastery(competency)` | §10 |
| `calibration(scope)` | §11 |
| `plan(horizon)` | §7 |
| `timeline(weeks)` | §14 |

The events that feed them are listed with every derived result as `evidence: [ids]`, so any claim can be traced back to its records.

### 4.6 Project settings (project.yaml, additive)

```yaml
settings:
  timezone: "America/Bogota"     # learner's day boundaries; default: host TZ at init
  day_starts_at: "04:00"         # a review at 01:00 belongs to the previous study day
  snapshot_max_file_mb: 20
  snapshot_max_total_mb: 200
  stale_activity_days: 14
```

### 4.7 Migration

- All v1 records stay valid and are read through adapters:
  - attempt v1 → v2 with `first_try: true`;
  - `confidence` enum → `confidence_pct`;
  - hint count → `hint.max_rung = min(hints, 3)` when assistance is `hint`.
- New writes use the v2 schemas.
- There is no rewrite of old files. `chiron migrate` is not needed.
- A single `audit.jsonl` is still read. New audit lines go to `audit/YYYY-MM.jsonl`.

## 5. The study model

```
goal ──► competency map ──► diagnostic ──► plan ──► session* ──► attempt* ──► assessment ──► review*
  ▲            ▲                 │            ▲         │                         │              │
  │            └── syllabus      │            └─────────┴──── derived from log ◄──┴──────────────┘
  └──────────── learner chooses; Chiron proposes with reasons
```

1. **Goal.** The learner states what and why. The goal may carry a date and a budget. Chiron asks once for an implementation intention ("when and where will you study?").
2. **Competency map.**
   - The agent proposes small, observable competencies with prerequisites and confusable pairs. The source can be the learner's words, a syllabus, a table of contents or a PDF.
   - The learner confirms.
   - `chiron_competency_upsert` takes a batch with `dry_run: true` first. It returns the diff and rejects cycles.
3. **Diagnostic.**
   - For each goal competency, write one short diagnostic item, unaided and labeled "not graded".
   - Prequestions (digest §7) count as diagnostics for new topics.
   - The diagnostic sets the starting expertise and places the learner in the prerequisite graph (§9.8).
4. **Plan.** `chiron_plan` returns today's or this week's agenda (§7). Plans are derived and never stored. A session stores only the hash of the plan it was shown.
5. **Session.**
   - `chiron_session_start` opens a session. It is idempotent per host while a session is open.
   - Every attempt, review and hint carries `session_id`.
   - `chiron_session_end` records minutes, the reason, an optional next intention, and the learner's share of the content.
   - A session left open longer than 6 hours is closed as `inferred` at its last event, when the next session starts.
6. **Attempt.** The learner's own work, with:
   - confidence before feedback;
   - mode and ICAP level;
   - the highest hint rung, derived from hint records (§8.3).
7. **Assessment.**
   - Rubric judgment plus mechanical checks, with the 0.1.0 honesty rules kept.
   - Two additions: hint-rung caps (§8.4) and a requirement for a misconception tag on high-confidence errors (§11.2).
8. **Review.** Spaced retrieval under the scheduler (§9). Only the first try of the day changes the memory state. Later tries count toward the criterion.

## 6. Learning flows within a session

The agent runs the flows, following the skills in §17. The engine provides the data and enforces the rules.

| Flow | When the planner proposes it | Shape |
| --- | --- | --- |
| **Prequestion** | New competency, no attempts yet | 2–4 `prequestion` items. Ungraded, with confidence recorded. Revisited after instruction as an `explain_why` item. |
| **Productive failure** | New *conceptual* competency, learner not frustrated (no 2 failed first tries on any item in this session), `importance != optional` | A 10–20 minute `compare_cases` or open problem with several approaches. Only rung L0–L1 hints are allowed. The skill tells the learner up front that the problem is meant to be hard. Consolidation compares the canonical solution with the learner's attempts. |
| **Worked example → fade** | Expertise is `novice` | A `worked_example` scaffold, then a paired `problem`. Then `completion`, fading the step the learner has shown on their own. Then `full_problem`. |
| **Self-explanation** | Planned: a deterministic third of `due_review` entries for units that are not `durable` carry `elaborate: true` (chosen by a hash of the unit and its last first try, so the same plan flags the same entries) | After a correct answer: "why does this hold, and when would it fail?", judged against the item's key ideas. `chiron_review_record` stores the result as `elaboration: "met" \| "missed"`, which reaches the trial and never changes the grade. |
| **Closing retrieval** | Every session | One unaided retrieval item covering the session's content. `session_end` warns when it is missing. |

## 7. The planner

### 7.1 Candidates

Each candidate is `{ kind, target, item_id?, activity_id?, est_minutes, rule, reason, evidence[] }`.

There are nine kinds of candidate. Each is produced by a small pure generator:

| Rule id | Generator |
| --- | --- |
| `requeue` | Items the learner failed in the open session, not yet recalled once (§9.3). |
| `hypercorrect` | High-confidence errors whose 1–3 day follow-up is due (§11.2). |
| `due_review` | Memory units with `R_now ≤ desired_retention`, or past the deadline cap (§9.4). |
| `reteach` | Leeches (§9.5): a 15-minute rebuild of a unit that keeps lapsing: a worked example, a `compare_cases` against its confusable partners when it has any, then a new variant through `chiron_item_upsert`, recorded as an activity and assessed. It replaces the unit's due reviews and ranks right after them. |
| `open_activity` | Activities that are open, touched within `stale_activity_days`, and not closed. |
| `drill` | Open misconceptions and confusion pairs, as error-log drills (digest §13). |
| `prerequisite` | Goal competencies blocked by an unmet prerequisite. The candidate targets the prerequisite. |
| `ladder` | The 0.1.0 `next()` ladder per competency: resubmit, worked example, fade, no hints, transfer, corroborate, next level. Its relearning and delayed-retrieval steps are absorbed by `due_review`. A goal unit with a single retrieval on an earlier day (typically part 1 of a split unit, §7.3) gets `part 2: a completion problem` instead of a drill. |
| `new` | The next goal competency in topological order whose prerequisites reach `guided_application`. Among the available ones, the order is `w_importance × (1 + 0.5 × dependents)`, so a unit many others build on comes first. |

The session bookends of `today` carry two more rule ids that never compete in triage: `prequestion` (the opening question of the first new unit, which carries its item so the unit's own entry does not ask again) and `free_recall` (the opening recall of the last-studied unit and the closing retrieval). When time is left because units wait for prerequisites introduced today, `today` says so in its notes.

### 7.2 Ordering

The order is lexicographic. Hard constraints come first, then a score.

1. `requeue`. Never leave a session with an item failed and not recalled.
2. `hypercorrect`.
3. `due_review`, ranked by `priority = (1 − R_now) × w_importance × (1 + 0.5 × dependents_in_goal) × urgency`, where:
   - `w_importance` = core 1.0, supporting 0.7, optional 0.4;
   - `urgency` = 1 with no date, and `1 + 2 / max(1, days_to_target)` otherwise.

   A `reteach` step for a leech (§9.5) comes right after the due reviews; it stands in for that unit's own reviews.
4. `open_activity`, most recent first.
5. `drill`, then `prerequisite`, then `ladder`.
6. `new`. This is offered only if all of the following hold:
   - the remaining budget is at least the item's estimate plus 5 minutes;
   - the success rate on the last 20 first-try reviews is at least 0.65;
   - the due backlog fits in one day's budget.

   The band check (§7.6) can further restrict new material.

   The "plus 5 minutes" is the opening and closing retrieval (2 + 3 minutes), reserved up front, not a second margin; otherwise a 20-minute day never fits a 12-minute new unit. Two more rules keep a small budget moving, and both came out of the simulation (§20.2):
   - A `ladder` step may not take the room the day's first `new` unit needs when the gate above allows new material. Otherwise one started competency's ladder fills every day and the goal never reaches its second competency.
   - With a target date, a new unit is started only while every started goal unit still fits one retrieval in the last two days before the target: about `2 × (budget − 5) / 2` units. Past that, `new` is deferred with reason `budget` and a note that names the limit. The gate lifts after the target date.

Every candidate that is not taken is still reported, with a `deferred_reason`: `budget`, `band`, `backlog`, `blocked`, or `stale`. A deferral is never silent.

### 7.3 Horizons

- **`next`:** the single best candidate, plus up to two alternatives with their reasons. The learner always chooses (digest §19). This replaces `resume.next` and `progress.suggested_next`.
- **`today`:** candidates are packed greedily into `daily_budget_min`, or the `budget_min` argument. The output runs:
  1. a short opening retrieval;
  2. due reviews, interleaved (§7.5);
  3. drills;
  4. new material, if allowed;
  5. a closing retrieval.

  Each block shows its estimated minutes.

  **Short days.** When the first new unit (or prerequisite) that does not fit leaves 6 to 11 minutes free, it is split instead of deferred: part 1 (`part: 1`, reason `new (part 1)`) is the opening prequestion, a worked example and one retrieval of its key step, 6 minutes. That retrieval makes the unit `learning` with one trial, so the next study day plans `part 2: a completion problem` as a `ladder` step. At most one unit is split per day, and never one held back by the band, backlog or coverage gates.

  **Coverage forecast.** With a target date, `today`, `week` and `chiron_resume` carry a `coverage` object when the week simulation, run to the nearest target date at the current budget, leaves goal competencies never introduced: `{ target_date, budget_min, at_risk: { competency, reason }[], extra_min_per_day, note }`. `extra_min_per_day` is the smallest increase (binary search up to +120) at which the simulation introduces them all, or `null`. The note reads "at risk: projection not reached by 2026-03-26 at 20 min/day; +6 min/day, a later target date, or drop it from the goal". Without a target date, or when everything fits, there is no `coverage`.
- **`week`:**
  - Simulate the memory state forward day by day on the learner's `study_days`, read in `settings.timezone`. A unit blocked only by prerequisites becomes available the day after its last prerequisite is introduced (or its part 2 is done), so a prerequisite chain fills the week instead of stopping at its first link. Current units come back on their FSRS due dates; a unit introduced in the forecast comes back 1, 3, 7 and 21 days later. Every review is assumed to succeed. A day with 6 to 11 minutes left starts part 1 of the next unit (`"x (part 1)"`) and does part 2 (6 minutes) on the next study day.
  - Spread the projected review load.
  - Place new material on days that are not the day before the target date.
  - Put the first review of new hard material on the next study day (digest §20).
  - Reserve the 1–2 days before a target date for retrieval only.
  - Apply the coverage gate of `today` to every forecast day before a target date. Each forecast new unit counts as one more started unit. When the next one would exceed what the two days before the target can retrieve, new material waits until the target has passed, and the forecast carries the same note.
  - The output is a per-day list with minutes, and the projected load against the budget.

  The week plan is a forecast. It is labeled as one and recomputed every day.

### 7.4 Time estimates and expertise

**Default minutes by item kind:**

| Item kind | Minutes |
| --- | --- |
| recall, definition | 1.5 |
| short_answer, method_id | 3 |
| predict_output, trace | 4 |
| parsons | 6 |
| explain_why, key_idea | 5 |
| fill_gap, modify | 10 |
| kata, write_to_tests | 15 |
| debug | 12 |
| problem | 12 |
| proof_reconstruction | 15 |
| proof_validation | 12 |
| compare_cases, compare_methods | 15 |

After 5 observed `duration_s` values for a (learner, kind) pair, the estimate becomes their median. An item's own `est_minutes` overrides both.

**Expertise per competency:**

| Level | Condition |
| --- | --- |
| `advanced` | Independent level reached unaided, and at least 3 of the last 4 first tries succeeded. |
| `novice` | Below `guided_application`, or 2 or more of the last 3 first tries failed. |
| `intermediate` | Everything else. |

Expertise chooses the scaffold of `ladder` and `new` candidates (digest §9).

### 7.5 Interleaving

`chiron_practice_set` and the review block of `today` build mixed sets:

1. Take the due units.
2. Group them by `confusable_with` closure, plus pairs from the confusion log. Pairs come from reviews where `method_chosen ≠ competency`.
3. Within a set, alternate competencies, and never serve two items of the same competency back to back when another is available.
4. For interleaved items, prepend a `method_id` step ("which method applies?"). The answer is recorded in `method_chosen`.
5. Competencies first acquired less than 1 day ago stay blocked (digest §5). They are served together, not mixed.
6. If only one competency is available, return a blocked set with `reason: "no confusable partner due"`.
7. Interleaving needs items. A `new` or `prerequisite` entry for a competency with fewer than 2 non-prequestion items asks, in its reason, for the missing variants (same method, different surface) through `chiron_item_upsert` while the unit is being acquired.
8. A pair cannot be interleaved when one side has no items. When a declared look-alike (`confusable_with`, either direction) has no non-prequestion item, the `due_review` entry of its partner and the `gaps` of `chiron_practice_set` name it and ask for a variant of it through `chiron_item_upsert`.

### 7.6 Success band

The planner tracks the first-try success rate over the last 20 review trials, per goal. The band is centred on the goal's `desired_retention` r (the highest among the goals in scope; 0.9 without a goal): a calibrated FSRS aiming at r produces about r first-try success, so that rate is in band, not "too easy".

- **Too easy (`high`):** at least 20 first tries, a rate above r + 0.05, and the lower bound of the Wilson interval (z = 1) above r. At r = 0.9 only 20 of 20 qualifies; at r = 0.8, 19 of 20 does. Prefer harder `far` and `near` variants, drop one scaffold level, and suggest a harder transfer item. The note never advises longer gaps: intervals belong to the scheduler and are often capped by the target date. Desired retention is not changed silently.
- **Too hard (`low`):** below r − 0.15 (0.75 at r = 0.9), from 5 first tries.
  - Add scaffolding: completion items, or a worked example for the failing competency.
  - Pause `new`.
  - Shrink the next day's plan to 70% of the budget.

The band is reported as a heuristic, with its sample size.

### 7.7 Backlog triage

When `today` cannot fit its required candidates (requeue, hypercorrect and due reviews), it:

1. drops `new`;
2. then drops `ladder` and `drill`;
3. then serves due reviews by priority until the budget runs out.

Reviews it could not fit stay due. They are reported as `carried_over`, with a neutral sentence:

> 12 reviews carried to tomorrow; at 20 min/day the backlog clears in about 3 days.

There is no penalty language.

## 8. Tutor policy: hint ladder and no answer-giving

### 8.1 The contract

The text below is embedded verbatim in every skill (§17.2):

> Never show an answer, solution or proof before the learner commits to an attempt. Explaining a concept is always allowed. Hints climb one rung at a time:
> - L0 asks the learner to restate the goal and their attempt.
> - L1 points (what does the failing test expect? which definition applies?).
> - L2 names the concept or principle.
> - L3 gives a targeted partial step or an analogous worked example.
> - L4 bottom-out gives the answer, only when the learner explicitly asks after a real attempt.
>
> Record each hint with `chiron_hint_record`. After L4, give a near-identical item for the learner to solve alone. Feedback names what is right, why, and the step or misconception at fault. It is never praise and never about the person. End each session with one unaided retrieval.

### 8.2 Server-side enforcement

The server cannot stop a model from typing an answer. It enforces everything that passes through its records.

- **Answer keys stay off the learner's path.**
  - `chiron_item_check` grades deterministic kinds (exact, numeric, choice, order) and returns only the verdict and the wrong positions.
  - For `rubric` and `tests` items it returns the key ideas or the hidden-test command to the agent, marked `agent_only: true`, and logs `key_accessed`. This is the "pre-written solution given to the tutor" pattern (digest §23). The tutor needs the key to grade and to give hints without making errors.
- **Reveal needs a recorded attempt.**
  - `chiron_item_check` with `reveal: true` returns the answer only if a first-try attempt or review on that item exists in the open session.
  - Otherwise it returns `REVEAL_BEFORE_ATTEMPT`, with `hint: "ask for an attempt first (L0)"`.
  - A reveal writes a hint record with `rung: 4`.
  - It also queues a `requeue` candidate for a near-identical item: same `family`, different item. If no such item exists, the requeue candidate is "author a variant" (§10.3).
- **A check in a session is the review of record.** With `session_id`, every verdict and every reveal of `chiron_item_check` appends a review of the item: `correct` is `recalled`, `incorrect` is `forgot`, and a reveal is `forgot` at rung 4 with assistance `generated`. The learner's `confidence_pct` passes through, and a confident wrong answer needs a misconception tag, as in `chiron_review_record`. The planner's `requeue` rule reads trials, so a reveal or an error stays in the session's plan after context compaction. Without `session_id` nothing is recorded, and the response says so; rubric and tests items give no verdict and are recorded by the agent with `chiron_review_record` or an assessment.
- **Hints are not tries.** `after_attempt` on a hint is kept only when a try on its activity or item is on record (an attempt, or a review, which a session check writes); otherwise it is stored as `false` with a warning. Only reviews and attempts on an item (or an earlier version) let an agent-written item be vetted.
- **A hint log the agent cannot lose.** Hints are records. After context compaction, the agent's attempt label is merged with the stored hints (§8.3).

### 8.3 Deriving the assistance label

When an attempt or review is recorded, the server collects the hints for the same `activity_id` or `item_id` in the same session since the previous attempt.

- **Rung.** The stored rung is `max(declared, max hint rung)`. A declared rung lower than a recorded hint is raised, and a warning is returned.
- **Assistance level.** `bottom_out` or rung 4 means `generated`. Rungs 1–3 mean at least `hint`. A rung-0 hint (restate the goal) leaves the level at `none`.

### 8.4 Level caps from hints

These caps add to the 0.1.0 scaffold and assistance caps:

| Highest rung | Highest level demonstrated |
| --- | --- |
| 0 | Uncapped by hints |
| 1–2 | `independent_solution` is not allowed; the cap is `guided_application` |
| 3 | `guided_application` |
| 4 (bottom out) | `exposure`. The attempt is `generated` and never counts toward retention or mastery. |

L1–L2 hints still allow `guided_application`. That matches the 0.1.0 `hint` cap, so existing assessments do not change.

### 8.5 ICAP and agent dominance

- Session end accepts `learner_share`, the agent's estimate of how much of the substantive content the learner produced.
- If it is below 0.3, the session is tagged `passive_dominant`.
- The timeline (§14) reports how many sessions were agent-dominated. The next `plan` biases toward retrieval and production items.
- The figure is a self-report by the agent, and is labeled as one.

## 9. Scheduler: FSRS-6 with successive relearning

### 9.1 The memory unit

- **Default:** one memory state per competency. Any item of that competency serves as a probe.
- **Variant choice:** pick the active item the learner has seen least recently. Prefer a different `surface` from the previous probe. Never repeat the previous item when another exists.
- **Exception:** items with `schedule: "own"` keep their own state. Use this for definitions, theorem statements and syntax facts, where the item is the thing to remember. Their outcomes also feed the competency state as trials, but not as first tries.

### 9.2 Grades

Only the first try of the learner's study day counts. Grades map to FSRS as follows:

| Observed first try | FSRS grade |
| --- | --- |
| `forgot`, a `does_not_meet` assessment on that competency (§18 bug 2), rung ≥ 3, or bottom-out | Again (1) |
| `partial`, or rung 1–2 | Hard (2) |
| `recalled`, unaided, with confidence < 40 | Hard (2). The memory is fragile (digest §15). |
| `recalled`, unaided | Good (3) |
| `recalled`, unaided, latency under the kind's fast threshold, with confidence ≥ 80 | Easy (4), only when the learner explicitly accepts "that was easy" |

Assessments feed the scheduler as follows:

- A `meets` assessment of an unaided first try counts as a Good review on the assessment date.
- A `partially_meets` assessment counts as Hard.
- `inconclusive` assessments are ignored.

### 9.3 Successive relearning on top of FSRS

- **Acquisition.**
  - A unit is *acquired* when, within one session, it reaches 3 correct recalls (trials, not necessarily first tries), with at least one other item or 2 minutes between them.
  - Or when a `meets` assessment arrives for an unaided full problem.
  - Until then the unit is in `learning`. Reviews of a unit in `learning` count as acquisition trials. This fixes bug 11.
- **Relearning sessions.**
  - A unit that comes due needs 1 correct recall in that session.
  - A failure puts a `requeue` candidate back after at least 2 other items, until the unit is recalled once.
  - `trial` increments with each try. The FSRS same-day stability formula is applied to the extra trials, so a recall after a lapse in the same session restores some stability.
- **Relearning count.** `relearn_sessions` counts distinct study days, at least 1 day apart and after acquisition, on which the unit reached its criterion. The first-try outcome on those days is stored separately.

### 9.4 Intervals, deadlines and the actual delay

- `due_at = last_first_try_at + I(S, r)`, where `r` is the goal's `desired_retention`. With several goals, use the highest `r` among active goals that include the unit.
- **Actual delay (bug 10).** `R` uses the real elapsed time, so a success after 40 days on a 3-day interval raises stability far more than an on-time success. No ladder step is involved.
- **Deadline cap.**
  - With an active goal date D days away, `I ≤ max(1, round(0.2 × D))` (digest §3).
  - A unit whose next due date would fall after `target − 2 days` is pulled to `target − 1 or 2 days`. It falls on a study day if possible.
  - After the date passes, the goal turns `done` or stays active as the learner chooses. The cap is lifted.
- **Fuzz.** Add ±5% deterministic jitter, seeded by the unit id. Units learned together then do not all come due on the same day. The jitter is deterministic so tests and recomputation agree.
- **Bounds.** The interval is at least 1 day after acquisition and at most 365 days.

### 9.5 Lapses

- A first-try `Again` applies the FSRS lapse formula, capped at the stability before the lapse.
- It increments `lapses` and sets `retention_status = lapsed` until the next unaided first-try success.
- Progress and the queue read the same state. This fixes bug 1.
- **Leeches.** A unit that lapses 3 times, or twice within 14 days, counted since its last assessed re-teach, gets `leech_since` (the time of the lapse that tipped it). Re-drilling a leech does not help (digest rule 15), so the planner stops its `due_review` and `hypercorrect` entries and plans one `reteach` step instead (§7.1). A `requeue` inside the open session still runs, and in the two days before a target date a leech gets its due review like any other unit, since there is no time left to rebuild it. The first assessment that meets the goal after `leech_since` clears the flag and restarts the lapse count. `chiron_resume` lists leeches under `leeches` with the line "x keeps slipping; let's rebuild it rather than review it again".

### 9.6 Parameters

- Ship the FSRS-6 default weights.
- `chiron progress --scheduler` reports:
  - `reviews_for_fit`, the number of first tries;
  - log loss and RMSE of the defaults on this learner's history, once there are at least 100 first tries.
- Fitting personal weights is deferred until at least 1,000 first tries.
- FSRS-6 is implemented in-house in `src/domain/fsrs.ts` (about 150 lines). There is no runtime dependency.

### 9.7 Implicit credit through prerequisites

Practising a unit also exercises the units it builds on, as in FIRe (Math Academy). Chiron gives that credit only one level deep and bounds it.

- **When.** A counted, unaided first-try success on a unit, graded `Good` or better, credits each *direct* prerequisite that is acquired and not lapsed.
- **Not twice a day.** A prerequisite gets no credit on a day it was itself tried, and at most one credit a day.
- **How much.** The prerequisite's stability moves a fraction `w × 0.5^k` of the way towards what an on-time `Good` review would give. `w = 0.5` (`ENCOMPASS`), and `k` counts the credits since the prerequisite's last explicit first try. Implicit credit alone therefore never replaces explicit review: each further credit is worth half the last.
- **Clock unchanged.** `last_first_try_at` is not moved, so retrievability still decays from the last explicit retrieval. Only the interval grows.
- **Failure.** A first-try `Again` on the dependent marks each such prerequisite suspect. Its due date is pulled to at most one day later (`suspect_since`), so the learner checks the foundation before building on it again.
- `implicit_credits` on the memory state counts the study days on which the unit got implicit credit. Implicit credits are never first tries, so they do not count towards `reviews_for_fit` or the mastery claim.
- **Evidence.** The simulation (§20.2) runs units in chains of 3. The scheduler assumes `w = 0.5`, but the hidden learner gets only `0.25`. Implicit credit still removes about 5% of separate prerequisite reviews. Expected retention at review stays at or above 0.85 and within 0.03 of the no-credit run.

### 9.8 Diagnostic placement

An experienced learner should not climb the full ladder for units they already know. A diagnostic places them in the prerequisite graph.

- **Placing.** An assessment of a `role: "diagnostic"` activity that meets the goal unaided, on a full problem, acquires the unit (as any such assessment does) and *places* every ancestor that has no trials yet, through the whole prerequisite chain.
- **What placed means.** A placed unit is provisionally acquired: it starts from a fresh `Good` memory, gets no new-material slot and no ladder step, and its first check falls due the next day. The memory state carries `placed_at` until that check.
- **A failed check undoes it.** If the first try on a placed unit fails, the placement is dropped and the unit starts over as new. No lapse is counted, so it cannot become a leech.
- **Walking down.** When a unit's latest try is a missed diagnostic and some prerequisites have no trials, the unit is deferred as `blocked` and those prerequisites are proposed as a short unaided diagnostic first. Untried units below them wait for that diagnostic. A met one places its ancestors; a missed one walks down again.
- **Reported apart.** The timeline's goal status counts placed units under `placed`, not `acquired`, and lists them, until their first check.

## 10. Mastery, transfer and the probe bank

### 10.1 Statuses per competency

These replace the overlapping 0.1.0 flags. Every status is computed from one shared event history.

| Status | Definition |
| --- | --- |
| `not_started` | No attempts. |
| `learning` | Attempts exist; not acquired (§9.3). |
| `acquired` | Acquisition criterion met. |
| `retained` | An unaided first-try success with a delay of at least 1 day after acquisition, and no later lapse. |
| `durable` | `retained`, plus 3 or more relearning sessions on distinct days, plus a latest first-try success with a delay of at least 7 days. |
| `independent` | The 0.1.0 independence rule: an unaided full-problem transfer task assessed at `transfer` or above. |
| `mastered` | All of the conditions in §10.2. |
| `lapsed` | Overlays the others: the latest first try was Again. |

### 10.2 The mastery claim

`mastered` requires all of the following:

1. `independent`.
2. `durable`.
3. At least 2 unaided first-try successes in distinct sessions on different days, with no hint above rung 0. At least one of them is on a transfer variant the learner had never attempted: the item was never served before, and its `family` differs, or its `transfer_distance` is `near` or `far`.
4. Level `independent_solution` or above, corroborated by 2 distinct activities or items (0.1.0 rule kept).
5. No open misconception scoped to this competency (bug 9).
6. No `lapsed` overlay.

`mastery_claim_supported` stays as a boolean, for compatibility. `mastery_missing: string[]` lists the conditions not yet met. The planner turns each missing condition into a candidate.

### 10.3 Transfer and variants

- Each competency in a goal should have at least 3 active items across at least 2 `surface` tags, plus one `compare_cases` item. `plan` reports `variant_gap` when that is not met.
- When a variant is missing, the candidate is `author_variant`:
  - The agent writes an item with `author: agent, vetted: false`.
  - It becomes `vetted: true` only when a mechanical check passes: tests run against the reference, a computer-algebra or numeric check succeeds, or the learner or a human confirms.
  - Unvetted items can be practiced, but cannot satisfy the transfer condition of §10.2.
- Self-rating ("I know this, skip it") can **add** a unit to the queue but never removes one (digest §14). `chiron_review_record` with `outcome: "skipped"` is rejected. The skill offers a quick retrieval instead.

## 11. Calibration and hypercorrection

### 11.1 Capturing confidence

- Confidence is captured before feedback, on every first try that the skill samples. The default sample is all reviews and 1 in 2 practice attempts.
- Skills ask on a 5-point verbal scale: guessing, unsure, maybe, fairly sure, certain. These are stored as 10, 30, 50, 75 and 95. A direct percentage is accepted too.

### 11.2 Hypercorrection

A high-confidence error is a first try with confidence ≥ 75 whose outcome is `forgot`, `does_not_meet` or Again-graded. When one is recorded:

- `chiron_assessment_record` requires one of two things:
  - at least one misconception tag;
  - `no_misconception_reason`, for a slip that is not a belief.
- The server schedules a `hypercorrect` follow-up for the same unit 1–3 days later. It is 2 days by default, and never later than the FSRS due date.
- A second follow-up comes about 7 days later, using a different variant (digest §15).
- The feedback the skill gives contrasts the learner's answer with the correct one.

A **low-confidence correct** first try (confidence < 40) is graded Hard (§9.2), which shortens the interval.

### 11.3 Metrics

`chiron_progress` with `view: "calibration"` returns:

```ts
{
  n: number,                      // rated first tries
  brier: number | null,           // mean (p − correct)^2; null when n < 10
  overconfidence: number | null,  // mean(p) − accuracy
  curve: { bin: "0-20"|"20-40"|"40-60"|"60-80"|"80-100", n: number, mean_confidence: number, accuracy: number }[],
  high_confidence_errors: { total: number, corrected_on_followup: number },
  trend: { window: "4w", brier_then: number | null, brier_now: number | null },
  scope: "project" | slug,
  note: string,                   // e.g. "too few rated items (6); showing counts only"
}
```

The timeline shows one plain sentence when `n ≥ 10`, for example:

> When you said 'certain', you were right 62% of the time (21 items).

## 12. Code practice

### 12.1 Lab placement

`chiron_lab_create` decides where a lab goes, so the learner has nothing to manage.

- **Learner-visible directory:** `<project>/labs/<competency>/<NN>-<slug>/`. The agent may pass `dir` to override it, but it must stay inside the project root unless `allow_external` is set. The directory contains:
  - `README.md`: spec and constraints, written by the agent;
  - starter files;
  - visible tests.
- **Hidden material:** `.chiron/labs/<lab_id>/hidden/` holds the hidden tests and `.chiron/labs/<lab_id>/reference/` holds the reference solution. These are out of view, not secret. A learner who owns the repository can open them. The skill says so once, and Chiron does not pretend otherwise.
- **Lab record:**

```ts
lab = {
  schema: "chiron.lab/1", id, project_id, competency, item_id?, format,
  dir, language, toolchain: { name, version?, detected_by },
  test_command, hidden_test_command?, created_at,
}
```

### 12.2 Toolchain detection

Detection is read-only. Chiron never installs anything and never runs learner code. In order:

1. Explicit `language`.
2. Markers in `dir` or its ancestors up to the project root:

   | Marker | Toolchain and test command |
   | --- | --- |
   | `package.json` | node; `npm test` or a detected vitest/jest |
   | `pyproject.toml` / `requirements.txt` | python; `uv run pytest` if uv is on PATH, else `python3 -m pytest` |
   | `Cargo.toml` | `cargo test` |
   | `go.mod` | `go test ./...` |
   | `CMakeLists.txt` | `ctest` |
   | `deno.json` | `deno test` |
   | `*.cabal` | `cabal test` |
   | `Makefile` with a `test` target | `make test` |

3. PATH probes, run with a 1 s timeout per probe: `node`, `python3`, `uv`, `cargo`, `go`, `deno`, `gcc`/`clang`.
4. If no language can be chosen at all, return `TOOLCHAIN_MISSING` and create nothing. If the language is known but its toolchain is not on PATH, still write the lab and its scaffold, record `not_run` with the reason, the languages that *are* available and a one-line install hint. A `runner_prefix` (per call, or `settings.runner_prefix` in `project.yaml`, e.g. `nix shell nixpkgs#cargo -c`) goes in front of every command and supplies the toolchain.

The skill then offers either a language that is available, or non-executable formats (predict, trace, Parsons) for the same competency.

### 12.3 Formats

| Format | Lab contents | How it is checked |
| --- | --- | --- |
| `predict_output` | A snippet; the learner writes a prediction before running | `exact` or `numeric` check, then the agent runs the snippet and shows the real output |
| `trace` | A snippet plus a trace table to fill | `exact` per row |
| `parsons` | `lines.txt`, shuffled. Distractors are added only after the base version is acquired. | `order` check. Reports the first wrong position. |
| `fill_gap` / `modify` | Starter code with marked gaps; visible and hidden tests | `tests` |
| `write_to_tests` / `kata` | Spec plus tests. A kata repeats with a new constraint (no loops, O(n), a different API). | `tests`. A kata repetition is a new item in the same `family`. |
| `debug` | Working code plus one seeded bug; a failing test | `tests`, plus an `explain_why` on the bug |
| **PRIMM** | A sequence of 5 activities linked by `follows`: predict, run, investigate (questions), modify, make | Per stage, as above. The planner continues the chain through `follows` (bug 13). |

### 12.4 Running and recording tests

1. The agent runs `test_command`, and `hidden_test_command` if there is one, in its own shell. Where a toolchain cannot point at a test folder (Rust, Go, C++), `hidden_test_command` copies the lab and the hidden tests into `.chiron/cache/checks/`, runs there and deletes the copy (POSIX shells). A lab whose learner files hold no tests says so (`learner_can_run_tests: false`), since its `test_command` checks nothing. Hidden and reference paths may repeat their folder name (`hidden/tests/x.rs`); the prefix is dropped. Learner text files that name `.chiron/`, `hidden/` or `reference/` paths are refused.
2. It names the failing test before giving any hint (digest §18).
3. It records a `test_run` check with:
   - `executed_by: agent`;
   - the command;
   - `output_sha256`;
   - the toolchain, from the lab record.
4. A `test_result` basis still requires a check that really ran (0.1.0 rule).
5. The agent never writes code into the learner's starter files. It may create new lab files only while setting up a lab, before the learner starts.

## 13. Proof and math practice, and evidence intake

### 13.1 Item kinds and their sequence

| Kind | First use | Check |
| --- | --- | --- |
| `definition`, `statement` | After first exposure; `schedule: own` | `rubric` (the key terms), or `exact` for formulas with normalization |
| `key_idea` | After reading a proof: "the key idea in one sentence" | `rubric` |
| `proof_reconstruction` | Skeleton with missing lines or justifications, faded over sessions | `rubric`, line by line |
| `proof_validation` | A "proof" with a planted flaw. Introduced after reconstruction succeeds. | `rubric` (the location and the reason for the flaw) |
| `compare_methods` | Two solution methods side by side | `rubric` |
| `problem` | Interleaved sets with a `method_id` step first | `numeric` or symbolic check (§13.2), or `rubric` |

For a new proof, the sequence across sessions is fixed:

1. Line-by-line self-explanation ("which earlier line justifies this?").
2. Reconstruction from the skeleton.
3. Full production.
4. Validation of a flawed variant.

The `ladder` generator encodes this through `scaffold` and `follows`.

### 13.2 Symbolic answers

- Equivalence is checked mechanically, never by matching strings. The agent uses a computer algebra system if one is available (for example `python3 -c` with sympy, detected like a toolchain). Otherwise it uses numeric sampling at at least 5 random points within the stated domain, with a tolerance.
- The result is recorded as a `numeric_check` or `derivation_check`, with the command and the output hash.
- If no checker is available, the basis is `model_judgment` and the assessment's `unverified` list says so.

### 13.3 PDF, photo and handwritten evidence

`chiron_evidence_add` registers a learner file as evidence, linked to an attempt or activity:

- The file is hashed in place. The 0.1.0 artifact rules apply: path inside the project unless `allow_external`, and mime sniffing.
- The PDF page count is read from the trailer. An image is checked against its magic bytes.
- **Inbox intake.** A host may drop files in a folder of its own choosing. The agent passes the path with `allow_external: true` and `preserve: true`, so a snapshot survives when the host later moves the file. Chiron does not watch folders.
- **Transcription is optional.** It is labeled `verbatim`, `partial` or `summary`, and lists any unreadable regions. An assessment of handwritten work must set `readability` honestly. `unreadable` forces `inconclusive` (0.1.0 rule).
- The assessor compares the transcription with the image when both are available. Mismatches go in `limitations`.

## 14. Honest progress and resume

### 14.1 The timeline

`chiron_progress` with `view: "timeline"` returns a timeline for each week, or since the last session.

**What it contains:**

- Sessions and minutes, with planned minutes for comparison. A session started without `planned_min` records the plan's budget for that day (the goal's `daily_budget_min`, else 20).
- Study days: the goal's `study_days` when set (`source: "goal"`). Otherwise they are inferred from the learner's own habit: the weekdays practised in at least 2 of the 4 weeks before the window (`source: "inferred"`). With under 2 weeks of history there is nothing to infer from, and both study days and adherence are null.
- Adherence: study days in the window on which the learner practised at least once, as `k` of `n`.
- First-try retention at delays of 1 day or more, with the sample size.
- Units newly `retained`, `durable` or `mastered` in the window.
- Units that `lapsed`.
- Transfer items passed.
- The calibration sentence (§11.3).
- Goal progress: competencies in each status, against the goal list, with days to the target.
- Sessions where the agent produced most of the content (§8.5).

**Rules:**

- There is no streak field, no points and no "days in a row" anywhere in the outputs. A test enforces this (§20.4).
- Missed days are not counted against the learner.
- Comparisons are only with the learner's own past, never with others.
- Every number carries its sample size. Below n = 5, show counts instead of rates.

**Deltas are stated as facts.** For example:

> Last 7 days: 3 competencies retained (+2 vs last week), 1 lapsed (integration-by-parts), study days kept 2/3, 2 sessions, 40 min (same as last week).

A change of zero reads "same as last week", never a bare "(0)".

### 14.2 Implementation intentions

- The goal stores the learner's when-and-where plan. `session_end` asks for the next one.
- When a session starts outside the intended time, nothing is said. Intentions are prompts, not rules.
- When adherence falls below 50% for two consecutive weeks, `plan` proposes a smaller daily budget (−30%) and asks whether the intention still fits.

### 14.3 Resume

`chiron_resume` needs no topic and no project name when a default project resolves (§15.1). It returns:

1. The open session, if any. A session older than 6 hours is reported as interrupted and closed as `inferred`.
2. Since last time: the elapsed days, and the reviews that came due in the meantime, as a count with an estimate in minutes.
3. Due work first. The `next` from §7, with its reason and up to 2 alternatives.
4. Stale open activities (untouched for more than `stale_activity_days`), listed separately, with a suggestion to close or resume them. They never rank above due reviews (bug 4).
5. Open misconceptions, scoped per competency.
6. Files the learner can open, flagged when changed since their assessment (0.1.0 behavior).
7. Active goals with days to the target.
8. `coverage`, when goal competencies will not be introduced before the target date at the current budget (§7.3).
9. `leeches`: units that keep lapsing (§9.5), each with its lapse count and a rebuild line; the plan's `reteach` step covers them.

**After a long absence** (more than 14 days):

- The opening line is neutral: "Last session was 23 days ago. 18 reviews are due; a 20-minute session covers the 9 most at risk."
- The plan is triaged per §7.7.
- New material is held back until the backlog fits in about 3 days of budget.

### 14.4 Weekly review flow

The `chiron-plan` skill runs a weekly review, on request or when the hook (§17.4) reports that 7 or more days have passed since the last one:

1. The timeline for the week.
2. A calibration sentence.
3. The goal list. The learner can confirm, pause or change each goal.
4. The week plan.
5. An implementation intention.

It writes only a goal revision, if anything changed, and a session record.

## 15. Placement, multi-host use and hygiene

### 15.1 Project resolution (R1; bugs 3 and 8)

Order of resolution:

1. `project_root` argument.
2. `project` argument as a registered alias.
3. `CHIRON_PROJECT_ROOT` environment variable.
4. A `default: <alias>` entry in the registry (`$CHIRON_CONFIG_DIR/projects.yaml`, default `~/.config/chiron/`).
5. CLI only: discovery upward from cwd.

If none of these resolves, the error is `NO_PROJECT`. Its hint names the options, and the setup skill handles it.

- **`--project` argument.** The CLI treats the value as a path if it contains a path separator, starts with `.` or `~`, or names an existing directory relative to cwd. Otherwise it is an alias. If it is both an existing directory and a registered alias, the result is `AMBIGUOUS_PROJECT`, with both candidates listed.
- **`chiron_project_init` is idempotent:**
  - On a directory that already has a matching `.chiron/project.yaml`, it returns `{created: false, project_id, root}`.
  - If the name or objective differs, it returns `{created: false, differs: [...]}` and changes nothing.
  - An optional `timezone` (IANA) is stored as `settings.timezone` on a new project. Without one, init records the detected zone (a valid `TZ`, else the host's, else `UTC`) and returns `timezone_source: detected` with a one-line note for the learner; setup never waits on the question. `chiron_project_settings` changes the zone, `day_starts_at` or `runner_prefix` later.
  - `PROJECT_EXISTS` is removed.
- **Choosing a folder.** The setup skill uses an env or registry default when one exists. Otherwise the agent proposes `<cwd>/study` or a folder the learner names, and confirms in one line. It never asks open-ended questions about paths.
- **`chiron_project_register`** gains `default: boolean`.

### 15.2 Performance (bug 12)

- `.chiron/cache/index.json` maps each record path to `{mtime_ms, size, sha256, parsed}`. `loadAll` re-parses only files whose `(mtime, size)` changed. The cache is never authoritative: if it is missing or corrupt, Chiron rebuilds it silently.
- Derived views are memoized within a process. As built:
  - Each file version decodes once into a shared, frozen record. A load is identified by the records it returned (a digest of their process-unique serials), not by the generation counter alone. Concurrent reads therefore cannot attribute one load's records to another load's state.
  - The FSRS replay (trials and memory states) is kept per record set, together with the competencies and settings it was combined with. Up to four sets are kept.
  - Only `r_now` depends on the clock, so each call re-evaluates `r_now` and progress at its own exact `now` (`statesAt`). Nothing is rounded to the minute, and the result equals an uncached computation.
  - `plan`, `resume`, `session_start`, `practice_set` and `chiron_progress` read through the memo.
- **Targets on a laptop-class machine, with 10,000 records:**
  - cold `plan today` under 1.5 s;
  - warm under 300 ms;
  - `resume` under 300 ms warm.

### 15.3 Repository hygiene

- Init writes `.chiron/.gitattributes` containing `*.jsonl merge=union`. Only Chiron's own folder is touched.
- `audit/` rotates monthly.
- Snapshots are capped by size: `snapshot_max_file_mb` and `snapshot_max_total_mb`. Going over either returns `SNAPSHOT_LIMIT`, unless `allow_large` is set.
- `chiron_project_status` reports `.chiron/` disk use by folder.

### 15.4 Runtime robustness

- **Launcher.** `server/main.js` starts with a guard that checks `process.versions.node` against 22 and writes a one-line reason to stderr before exiting. A broken install then shows a cause, not just `CONNECTION_CLOSED`.
- **`chiron doctor`** (CLI only) checks:
  - Node version;
  - that the plugin root resolves;
  - that the registry and env default resolve;
  - that the project is writable;
  - the index cache;
  - the `.gitattributes` entry;
  - snapshot size;
  - that a stdio handshake with the bundled server succeeds.

  It prints pass, warn or fail lines and exits non-zero on failure.
- **Plugin roots.**
  - Every command goes through the plugin's `bin/chiron`, never PATH. Claude Code manifests use `${CLAUDE_PLUGIN_ROOT}/bin/chiron`.
  - The Codex `mcp.json` uses `./bin/chiron`: the Agent Plugins spec resolves a `./` command against the plugin root and expands no placeholder in `command`.
  - State is never written under the plugin root.
- **Multi-host.**
  - A host that wants several agents to share progress sets the same `CHIRON_CONFIG_DIR` and `CHIRON_PROJECT_ROOT` for each.
  - `session_start` takes `host` (free text) so concurrent sessions from different hosts stay distinct.
  - Every write is a new file with a unique ID, so a union is consistent (§4.1).

### 15.5 Events and exports for composition

- `chiron_export` with `format: "ndjson"` and `since` returns events read from `audit/`. Each event has the shape `{seq, at, type, id, competency?, item_id?, session_id?, external_refs?}`.
- The `type` values are:
  - `attempt.recorded`
  - `assessment.recorded`
  - `review.recorded`
  - `item.upserted`
  - `goal.set`
  - `session.started`
  - `session.ended`
  - `competency.status_changed`
  - `misconception.opened`
  - `misconception.resolved`
- `seq` is a monotone cursor (`<YYYY-MM>:<line>`). This lets a host link Chiron records to anything else through `external_refs`, without Chiron knowing what the other end is.
- `format: "markdown"` is the 0.1.0 summary.

## 16. MCP tools and CLI

### 16.1 Conventions

- **CLI names.** A CLI command is the tool name without `chiron_`, with `_` turned into `-`. Sugar aliases are listed in §16.4.
- **Project selector.** Every tool except `project_init`, `project_register` and `project_unregister` accepts the selector `{project_root?, project?}`. Resolution follows §15.1.
- **Output size.**
  - Outputs stay under 8,000 characters by default.
  - List outputs take a `limit` and return `truncated: true` and `next_cursor`.
  - Long outputs drop detail before structure, so they also fit the smaller output budgets of other hosts (about 2,500 tokens).
- **Errors.** Errors keep `{code, message, hint?}`. New codes:
  - `NO_PROJECT`
  - `AMBIGUOUS_PROJECT`
  - `REVEAL_BEFORE_ATTEMPT`
  - `TOOLCHAIN_MISSING`
  - `SNAPSHOT_LIMIT`
  - `GOAL_NOT_FOUND`
  - `SESSION_NOT_OPEN`
  - `CYCLE`
  - `MISCONCEPTION_REQUIRED`

### 16.2 The tool list (28)

`R` means read-only. `A` means append. `I` means idempotent.

| # | Tool | Ann. | Status |
| --- | --- | --- | --- |
| 1 | `chiron_project_init` | A, I | fixed (idempotent) |
| 2 | `chiron_project_status` | R | + disk use, problems, scheduler stats |
| 3 | `chiron_project_register` | A, I | + `default` |
| 4 | `chiron_project_unregister` | A, I | unchanged |
| 5 | `chiron_competency_upsert` | A, I | + batch, `dry_run`, importance, confusable_with |
| 6 | `chiron_goal_set` | A | new |
| 7 | `chiron_activity_create` | A | + item_ids, icap, lab_id, uncategorized |
| 8 | `chiron_activity_list` | R | + `closed` status |
| 9 | `chiron_activity_get` | R | unchanged |
| 10 | `chiron_activity_close` | A, I | new |
| 11 | `chiron_item_upsert` | A | new |
| 12 | `chiron_item_check` | A | new (grades; logs key access and reveals) |
| 13 | `chiron_practice_set` | R | new |
| 14 | `chiron_lab_create` | A | new |
| 15 | `chiron_attempt_record` | A | v2 fields |
| 16 | `chiron_attempt_get` | R | unchanged |
| 17 | `chiron_attempt_supersede` | A, I | new |
| 18 | `chiron_hint_record` | A | new |
| 19 | `chiron_evidence_add` | A | new |
| 20 | `chiron_assessment_record` | A | + hint caps, hypercorrection rule, scoped misconceptions |
| 21 | `chiron_review_record` | A | v2 fields |
| 22 | `chiron_session_start` | A, I (per host while open) | new |
| 23 | `chiron_session_end` | A, I | new |
| 24 | `chiron_plan` | R | new (`next`, `today`, `week`); replaces `review_queue` |
| 25 | `chiron_progress` | R | + `view`: competencies (detailed rows carry `evidence_changed` when assessed files were edited since), calibration, timeline, scheduler, outcomes (retention against target with n, binned calibration, transfer with its denominator, effort, leeches, goal coverage) |
| 26 | `chiron_resume` | R | reworked (§14.3) |
| 27 | `chiron_rediscovery_record` | A | unchanged; now feeds progress (bug 14) |
| 28 | `chiron_export` | R | new: markdown or ndjson with `since`; replaces `export_summary` |

`chiron_review_queue` and `chiron_export_summary` remained one minor version as aliases whose descriptions started with "Deprecated: use …". They were removed from the tool list in 0.4.0 (see `docs/SCOPE.md`).

### 16.3 Schemas of new and changed tools

The tool descriptions below are the descriptions that ship. They lead with when to use the tool, and stay under 400 characters.

```ts
chiron_goal_set: {
  description: "Set or revise a study goal: what to learn, optional exam/deadline date, daily or weekly minutes, desired retention, and when/where the learner intends to study. Creates a new revision; never edits in place.",
  shape: withSel({
    goal_id: recordId.optional(),               // omit to create
    title: z.string().min(1).max(300).optional(),
    competencies: z.array(slug).min(1).optional(),
    target_date: isoDate.optional(), clear_target_date: z.boolean().optional(),
    daily_budget_min: z.number().int().min(5).max(600).optional(),
    weekly_budget_min: z.number().int().min(10).max(3000).optional(),
    study_days: z.array(DAY).optional(),
    desired_retention: z.number().min(0.8).max(0.95).optional(),
    intention_when: z.string().max(200).optional(), intention_where: z.string().max(200).optional(),
    status: z.enum(["active", "paused", "done", "abandoned"]).optional(),
  }),
  returns: { goal, created: boolean, warnings: string[] },
}

chiron_competency_upsert: {
  shape: withSel({
    competencies: z.array(z.object({ id: slug, name, description?, prerequisites?, importance?, confusable_with?, external_refs? })).min(1).max(200),
    dry_run: z.boolean().default(false),
  }),
  // single-object form {id, name, ...} still accepted
  returns: { added: slug[], changed: slug[], unchanged: slug[], errors: { id, code }[] }, // CYCLE, UNKNOWN_PREREQUISITE
}

chiron_plan: {
  description: "What to study now, today or this week. Due reviews and relearning first, then drills and open work, then new material within the time budget. Every entry has a reason; deferred work is listed with why.",
  shape: withSel({
    horizon: z.enum(["next", "today", "week"]).default("today"),
    goal_id: recordId.optional(),
    budget_min: z.number().int().min(5).max(600).optional(),
    session_id: recordId.optional(),            // for requeue awareness
  }),
  returns: {
    now, horizon, budget_min, est_min,
    blocks: { kind: "opening_retrieval"|"reviews"|"drills"|"open_work"|"new"|"closing_retrieval",
              entries: { rule, target, item_id?, activity_id?, prompt_preview?, est_min, reason, evidence: string[], part?: 1 }[] }[],
    deferred: { rule, target, deferred_reason, reason }[],
    days?: { date, est_min, entries: {...}[] }[],         // week only
    coverage?: { target_date, budget_min, at_risk: { competency, reason }[], extra_min_per_day: number | null, note },  // §7.3
    band: { first_try_success: number | null, n: number, target: number, state: "low"|"in_band"|"high"|"unknown" },
    notes: string[],
  },
}

chiron_session_start: {
  shape: withSel({ goal_id: recordId.optional(), host: z.string().max(60).optional(), planned_min: z.number().int().optional() }),
  returns: { session, resumed: boolean, closed_inferred?: recordId, plan: /* chiron_plan today */ },
}
chiron_session_end: {
  shape: withSel({ session_id: recordId, end_reason, next_intention_when?: string, next_intention_where?: string, learner_share?: number, note?: string }),
  returns: { minutes, attempts: number, reviews: number, closing_retrieval: boolean, warnings: string[] },
}

chiron_item_upsert: {
  description: "Add or revise a practice/probe item for a competency (recall, problem, proof step, code kata, Parsons...). Store the answer key here, never in the learner's files. Variants share a family; tag surface contexts for transfer.",
  shape: withSel({ item_id: recordId.optional(), item: itemBody /* §4.3 minus identity */ }),
  returns: { item_id, created: boolean, vetted: boolean },
}

chiron_item_check: {
  description: "Check a learner response against an item's key without revealing it. Deterministic kinds return a verdict and wrong positions. Rubric/test items return agent-only key ideas or commands. reveal=true returns the answer only after a recorded attempt and logs a bottom-out hint.",
  shape: withSel({ item_id: recordId, response: z.string().max(20000).optional(), order: z.array(z.number().int()).optional(),
                   reveal: z.boolean().default(false), session_id: recordId.optional(),
                   confidence_pct: z.number().int().min(0).max(100).optional(), misconception_tag: tag.optional(), no_misconception_reason: z.string().optional() }),
  returns: { verdict?: "correct"|"incorrect"|"partial", wrong_positions?: number[], agent_only?: { key_ideas?: string[], reference?: string, command?: string },
             revealed?: string, hint_id?: recordId, requeue?: { item_id?: recordId, author_variant?: true },
             review?: { review_id: recordId, outcome: "recalled"|"forgot", counted_as_first_try: boolean, due_at: string|null }, recorded?: string },
}

chiron_practice_set: {
  description: "Build a short practice set that interleaves confusable competencies and starts each item with 'which method applies?'. Returns prompts without answers.",
  shape: withSel({ competencies: z.array(slug).optional(), goal_id: recordId.optional(), size: z.number().int().min(2).max(20).default(6),
                   mode: z.enum(["interleaved", "blocked", "auto"]).default("auto") }),
  returns: { set_id: string, mode, reason, items: { item_id, competency, kind, prompt, method_id_step: boolean }[], gaps: string[] },
}

chiron_lab_create: {
  description: "Create a code exercise folder for a competency: spec, starter files and visible tests in the project, hidden tests and reference under .chiron. Detects the toolchain and returns the test command; does not run code.",
  shape: withSel({ competency: slug, item_id: recordId.optional(), format: z.enum(["predict_output","trace","parsons","fill_gap","modify","write_to_tests","kata","debug","primm"]),
                   language: z.string().max(40).optional(), dir: z.string().max(512).optional(), allow_external: z.boolean().optional(),
                   files: z.array(z.object({ path: z.string(), content: z.string().max(200000), visibility: z.enum(["learner","hidden","reference"]) })).max(50) }),
  returns: { lab_id, dir, language, toolchain, test_command, hidden_test_command?, created_files: string[], learner_can_run_tests, learner_brief },
}

chiron_attempt_record: {        // additions only
  shape: { ...v1, session_id?, item_id?, mode?, icap?, first_try?, hint_max_rung?: 0..4, bottom_out?: boolean,
           confidence_pct?: 0..100, duration_s?: number },
  returns: { attempt_id, assistance: { level, derived_from_hints: boolean }, hint_max_rung, matches_reference?: true, warnings: string[], next?: PlanEntry },
  // With item_id: if the summary or a text artifact contains the item's agent-written rubric reference verbatim
  // (case, whitespace and ';' ignored; references of 40+ characters), the level is recorded as generated.
}

chiron_attempt_supersede: { shape: withSel({ attempt_id, reason, replacement_id?, note? }), returns: { superseded: true, affected_assessments: recordId[] } }

chiron_hint_record: {
  description: "Record each hint as it is given, with its rung (0 restate, 1 point, 2 name concept, 3 partial step, 4 bottom-out answer). Chiron uses these to label the next attempt's assistance, even after context is lost.",
  shape: withSel({ session_id?, activity_id?, item_id?, rung: 0..4, requested_by: "learner"|"agent", after_attempt: boolean, summary: string }),
  returns: { hint_id, warning?: string },     // warning when rung 4 and after_attempt=false
}

chiron_evidence_add: {
  shape: withSel({ path, kind?, attempt_id?, activity_id?, allow_external?, preserve?, transcription_text?, transcription_by?, transcription_fidelity?, unreadable_regions? }),
  returns: { evidence_id, artifact: ArtifactRef, pages?: number, warnings: string[] },
}

chiron_activity_close: { shape: withSel({ activity_id, status: "completed"|"abandoned"|"superseded", reason, replaced_by? }), returns: { closed: true, was: "open"|"attempted"|"assessed" } }

chiron_review_record: {        // additions only
  shape: { ...v1 (outcome: recalled|partial|forgot), session_id?, item_id?, trial?: number, confidence_pct?: 0..100,
           hint_rung?: 0..4, latency_s?: number, method_chosen?: slug, accept_easy?: boolean },
  returns: { grade: 1|2|3|4, counted_as_first_try: boolean, state: { S, D, R_now, status }, due_at, requeue: boolean, hypercorrect_due_at?: string },
}

chiron_progress: { shape: withSel({ competency?: slug, view: z.enum(["competencies","calibration","timeline","scheduler"]).default("competencies"), weeks?: 1..12 }) }

chiron_export: { shape: withSel({ format: z.enum(["markdown","ndjson"]).default("markdown"), since: z.string().optional(), limit: z.number().int().max(5000).default(1000) }),
                 returns: { format, content?: string, events?: Event[], next_cursor?: string } }
```

### 16.4 CLI

The CLI exposes every tool under its mapped name, with flags matching the schema fields. Short aliases:

```
chiron next                     = plan --horizon next
chiron today [--budget 25]      = plan --horizon today
chiron week                     = plan --horizon week
chiron start / chiron stop      = session-start / session-end
chiron quiz [--n 6]             = practice-set --size 6
chiron progress --timeline      = progress --view timeline
chiron events --since <cursor>  = export --format ndjson --since <cursor>
chiron doctor                   (CLI only, §15.4)
chiron hook session-start       (CLI only, §17.4)
```

- `--json` gives machine output. Human output is short plain text.
- When the MCP server is unavailable, skills fall back to the CLI. The fallback table in each skill lists the 6 commands it needs.

## 17. Skills, agents and hooks

### 17.1 The set

The set drops from 8 skills to 6. Each user intent has exactly one owner, and the router skill hands off to the others.

| Skill | Owns the intent | Absorbs |
| --- | --- | --- |
| `chiron-start` | Starting or resuming study, "what now", "how am I doing" | `chiron-start` |
| `chiron-plan` | Goals, exams, syllabus or course setup, weekly plan, first-time project setup | `chiron-setup` |
| `chiron-learn` | Learning a new concept: prequestions, productive failure, worked examples, inquiry | `chiron-study`, `chiron-rediscover` |
| `chiron-practice` | Exercises, problem sets, code labs, katas, proofs | `chiron-practice` |
| `chiron-review` | Quizzes, flashcards, due reviews, "test me" | `chiron-review` |
| `chiron-assess` | Checking or grading submitted work, including handwritten and PDF work | `chiron-assess` |

`chiron-tutor` is removed as a separate skill. Its contract is embedded in all six (§17.2).

### 17.2 The embedded tutor contract

- Source: `skills/_shared/tutor-contract.md`, about 900 characters, the text of §8.1.
- The build writes it into each `SKILL.md`, between markers, right after the frontmatter. It is in the first 5,000 tokens, so it survives the post-compaction re-attach.
- The CLI fallback table is embedded the same way.
- A packaging test checks that the six copies match the source byte for byte.

### 17.3 Trigger descriptions

The MCP server also sends instructions (`src/tools/instructions.ts`) that route the same intents to these skills, because a host may answer without consulting skill descriptions; QA round 1 saw "quiero aprender…" and "what should I study today" answered with no skill at all.

Each description is 200–400 characters. It leads with the trigger, quotes literal user phrases in English and Spanish, and ends with a boundary clause. None depends on the word "Chiron". The combined description and `when_to_use` stay under 1,024 characters for every host.

- **chiron-start:** "Use when the user starts, continues or resumes studying, or asks what to study today, what is next or how they are doing: 'what should I study today', 'continue my study', 'where did I leave off', 'how am I doing', 'show my progress', 'qué estudio hoy', 'sigamos estudiando', 'cómo voy'. Opens and closes a recorded session. Not for one-off factual questions."
- **chiron-plan:** "Use when the user has an exam, final, test or deadline, sets a learning goal, asks for a study plan or a study session to be planned, or shares a syllabus to organize: 'I have a final in two weeks', 'plan a 40-minute study session', 'plan my week', 'tengo examen el…', 'arma mi plan de estudio'. Also first-time setup when study is requested and no study project exists."
- **chiron-learn:** "Use when the user wants to learn or understand a new concept, from scratch or in depth, not just get an answer: 'I want to learn X from scratch', 'teach me…', 'help me understand… so I can do it myself', 'quiero aprender… desde cero', 'enséñame…'. Asks a prediction question before any explanation. Not for quick lookups, resuming a study session, or tasks the user wants done."
- **chiron-practice:** "Use when the user wants exercises or hands-on practice: 'give me a coding exercise on X', 'an exercise on…', 'practice problems', 'a coding kata', 'no hints until I try', 'let me try a proof', 'set up a lab to practise X', 'dame un ejercicio', 'quiero practicar'. Tracks the attempt; hints only, never the learner's solution. Not for building the user's real project."
- **chiron-review:** "Use when the user wants to be quizzed or to review: 'quiz me', 'flashcards', 'test me on…', 'review what's due', 'what is due today', 'pregúntame', 'repasemos', 'tarjetas'. Retrieval before any answer; record the first try. Not for summarizing notes."
- **chiron-assess:** "Use right after the learner submits an attempt or answer, or when they ask to check, grade or correct their work, including photos or PDFs of handwritten work: 'check my solution', 'here is my attempt', 'is my proof right', 'grade this', 'corrige mi ejercicio', 'revisa mi demostración'. Evidence-based; never inflate."

### 17.4 Agents

- **`assessor`** (kept).
  - `tools:` gains `mcp__plugin_chiron_chiron__chiron_item_check`, `..._chiron_attempt_get` and `..._chiron_progress`. Names must use the plugin-qualified form.
  - It stays read-only and runs no code. It returns a draft assessment that the main context records.
  - **Fallback for hosts without subagents:** `chiron-assess` contains the same rubric inline, as "Assess in a fresh pass". Before reading the agent's own earlier feedback, re-read the attempt and the files, then fill the four dimensions with evidence. The skill picks the agent when the host supports it, and the inline pass otherwise.
- **`item-author`** (optional, new).
  - Writes variant, transfer, Parsons and seeded-bug items from a competency and a vetted reference. Where it can, it verifies them mechanically.
  - Works in isolation so the main context stays focused on the learner.
  - Tools: Read, Write limited to `.chiron/labs/**` and new lab directories, Bash for running reference tests, `chiron_item_upsert`.
  - It is optional because hosts without subagents can do the same steps inline (`chiron-practice` describes them).
- **No tutor subagent.** Tutoring is the conversation itself. A subagent would lose the learner's turns and add latency. The tutor policy lives in every skill.

### 17.5 Hook

There is one `SessionStart` hook: `"${CLAUDE_PLUGIN_ROOT}"/bin/chiron hook session-start`. When the launcher cannot start Node, it prints the reason as a JSON `systemMessage` and exits 0, so the learner sees a warning instead of nothing.

- The project is `CHIRON_PROJECT_ROOT` when set, else the one containing the session's folder (searched upward), else the registry default.
- If a project resolves, it prints at most one factual line (two before 0.4.0), for example:

  > Study: 7 reviews due (≈12 min). Goal 'linear-algebra-exam' in 9 days. Last session 3 days ago.

- If no project resolves at all, it prints nothing.
- Any other failure (a `CHIRON_PROJECT_ROOT` or registry default whose folder is gone, an unreadable registry or record, the budget running out) is one `systemMessage` line naming the error and pointing to `chiron doctor`, so a broken setup is visible instead of silent.
- It has a 1.5 s budget and always exits 0. The summary runs in a child process that is killed when the budget runs out, because a read that stalls (a network or cloud-synced folder) would otherwise keep Node from exiting until the host's 5 s hook timeout, which discards the output.
- It never writes state.
- The command string is static, so a host that pins hooks by hash keeps the trust it granted.

### 17.6 Activation evaluation

Until 0.4.0 an `eval/activation.yaml` file held 41 prompts (36 at first, plus 5 activation misses from QA round 1). Since 0.4.0 the runnable `evals/routing/` suite for `claude plugin eval` replaces it, with the scope in `docs/SCOPE.md`. The original file had:

- 6 positive prompts per skill, in English and Spanish;
- 6 hard negatives, such as "what is a derivative" with no wish to learn, "write this function for me" in the user's real project, and "summarize my notes".

The grader checks `tool_used: Skill` and the skill name. Before each release, `claude plugin validate --strict` and the eval run manually. The release gate is at least 90% correct owners and at most 1 false fire on the negatives. The eval needs a live model, so it is not part of `npm run check`.

## 18. Bug fixes from the audit

| # | Bug | Fix | Test |
| --- | --- | --- | --- |
| 1 | Retention and the queue disagree after a later `does_not_meet` | Both read `memoryState` (§9.5). A later failure lapses the unit everywhere. | Hard scenario H3 |
| 2 | A failed multi-competency activity resets every competency | An assessment that fails lapses only the competencies it names in `misconceptions` (tags are scoped per competency, see 9), or whose dimension `correctness` is `not_met` through a per-competency `attribution: { competency: slug, outcome }[]` field. A new optional field: without attribution, a single-competency activity behaves as before, and a multi-competency one lapses none, with a warning asking for attribution. | H2 |
| 3 | `project_init` is marked idempotent but errors | Idempotent init (§15.1) | `cli.test`, `mcp.test` |
| 4 | `resume.next` ranks a stale activity first; alphabetical fallback | `resume` uses the planner (§7.2, §14.3) | H9, H24 |
| 5 | Activities cannot be closed | `chiron_activity_close` | H24 |
| 6 | Attempts cannot be superseded | `chiron_attempt_supersede`. Superseded attempts are excluded from every derivation, and assessments citing them are flagged `cites_superseded`. | H23 |
| 7 | Phantom "general" competency | `activity_create` requires `competencies.min(1)` unless `uncategorized: true`. Uncategorized work is shown separately and never enters progress or the queue. Existing v1 records without competencies read as uncategorized. | H16 |
| 8 | `--project lab` treated as an alias | Path heuristic plus `AMBIGUOUS_PROJECT` (§15.1) | `cli.test` |
| 9 | Misconception tags resolve globally | A misconception key is `(competency, tag)`. `resolved_misconceptions` accepts `tag`, which applies to the activity's competencies, or `competency:tag`. | H17 |
| 10 | The actual delay is ignored | The FSRS retrievability term uses elapsed time (§9.4) | H1 |
| 11 | A competency never assessed `meets` never enters the queue | Acquisition through review trials (§9.3) | H18 |
| 12 | `loadAll` is O(N) per call | Index cache (§15.2) | H19 |
| 13 | The `review` role overlaps `review_record`; `follows` is unused | New activities with `role: review` are rejected, with a hint to use `review_record` (v1 records are still read). `follows` drives PRIMM and fading chains in the `ladder` generator. | `semantics.test` |
| 14 | Rediscoveries do not feed progress | Progress lists rediscoveries per competency as inquiry evidence. They do not raise the level without an assessment. The planner proposes a literature check when `novelty: unchecked`. | `semantics.test` |

Further hygiene from the audit:

- The packaging scan covers README.md and `docs/`, using a precise list of other tool names plus the user-path patterns. The broad common-word ban stays for `src/`, `skills/` and `agents/` only.
- The assessor's Codex limitation is covered by §17.4.
- Plugin-root expansion is covered by §15.4.
- Snapshot and audit growth is covered by §15.3.

## 19. Code layout

Every file stays at or under 500 lines (`check:loc`).

```
src/domain/
  schema.ts           (split: schema-core.ts, schema-records.ts, schema-v2.ts)
  fsrs.ts             FSRS-6 pure math
  memory.ts           grades, acquisition, relearning, memoryState, deadline cap
  mastery.ts          statuses, mastery claim, variants
  calibration.ts      Brier, curve, hypercorrection follow-ups
  planner.ts          candidates, ordering, horizons, triage
  interleave.ts       practice-set building, confusion pairs
  timeline.ts         honest progress
  hints.ts            assistance derivation, caps
  evidence.ts, rules.ts, progress.ts (slimmed), review.ts (deprecated shim)
src/storage/
  index-cache.ts, records.ts (generic append/read per kind), labs.ts, toolchain.ts, resolve.ts
src/tools/
  registry.ts (dispatcher only) + tools-project.ts, tools-study.ts, tools-items.ts, tools-progress.ts
src/cli/
  main.ts, aliases.ts, doctor.ts, hook.ts
```

## 20. Test strategy

### 20.1 Principles

- Every test uses `mkdtemp` under `os.tmpdir()` and an injected clock. No test reads or writes a real learner project, the user's registry or the home config. `CHIRON_CONFIG_DIR` points into the temp directory. A packaging test fails if any test file contains an absolute path outside the temp directory.
- Derived views are pure functions of the records and the time. Most tests therefore build records in memory and call domain functions, and only the end-to-end tests go through MCP.
- Reference data, such as the FSRS vectors, lives in `test/fixtures/` in this repository. It is committed static data, not runtime state.

### 20.2 Layers

| Layer | What it covers |
| --- | --- |
| **Unit (domain)** | `fsrs.ts` against 50 pinned vectors produced once with the reference implementation, to within 1e-6. Grade mapping. Acquisition and relearning counters. Deadline cap. Calibration math. Interleave ordering. Assistance derivation from hints. Level caps. |
| **Property** | Seeded and hand-rolled, with no new dependency. (a) A recalled outcome never decreases S, and a forgotten one never increases it. (b) Due dates fall within [1, 365] days and before the deadline cap. (c) Shuffling the order in which records are loaded never changes any derived view. (d) A self-rating can never remove a due unit. (e) Every plan entry has a non-empty `reason` and `rule`. (f) `today` never exceeds its budget except for `requeue` and `hypercorrect`, which are always reported. |
| **Simulation** | A simulated learner with a known forgetting curve and 60 units, 90 days, 20 minutes a day, following `plan today`. Acceptance: measured retention at review is between 0.85 and 0.93 at the 0.9 target. The daily load never exceeds the budget by more than 10% outside triage days. With an exam set at day 45, every unit gets at least one retrieval in days 43–44. "Every unit" means every started unit: at 20 minutes a day the learner can start about 14 of the 60 before the exam (the coverage gate in §7.2). Retention is measured on reviews the scheduler timed itself; reviews pulled early by the deadline cap land above the target by design and are reported separately (`test/simulation.test.ts`). |
| **Storage and integrity** | Atomic writes, locks, a corrupt file reported and skipped, an index cache rebuilt after deletion or corruption, the union of two concurrent writers. |
| **MCP** | Every tool lists. Schemas validate with ajv. Annotations match behavior: tools marked idempotent really are idempotent when called twice. Errors keep the `{code, message, hint}` shape. Outputs stay under 8,000 characters at a 10,000-record scale. |
| **CLI** | Name mapping and aliases. Resolution order (§15.1). `doctor` exit codes. `hook session-start` output, timing and exit 0. |
| **Packaging** | No other tool names or user paths in src, skills, agents, manifests, README or docs. Six skills, each with the tutor contract byte-identical to the source and descriptions between 200 and 1,024 characters. Agent `tools:` use plugin-qualified names. No `streak` key in any output schema. LOC at or under 500. |
| **Activation eval** | Manual, before release (§17.6). |

### 20.3 Acceptance criteria per feature

- **Goals and plan.** `plan today` with a goal, 3 competencies and no history returns:
  - an opening prequestion block;
  - `new` entries in prerequisite order;
  - a closing retrieval;
  - an estimate within the budget.

  Every entry has a rule and a reason.
- **Scheduler.**
  - Fixture vectors match.
  - A unit acquired today is due tomorrow at the earliest.
  - The interval after a first success at default difficulty is between 2 and 5 days.
  - The deadline cap holds.
- **Successive relearning.**
  - `durable` requires 3 relearning days.
  - A fail-then-recall within a session sets `requeue: true`, then false.
  - Only trial 1 changes S.
- **Hints.**
  - A hint recorded at rung 3, followed by an attempt declared `none`, is stored as `hint`, with a warning.
  - `reveal` before an attempt returns `REVEAL_BEFORE_ATTEMPT`.
  - A reveal after an attempt writes a rung-4 hint and returns a requeue.
- **Calibration.**
  - Fewer than 10 rated items returns `brier: null` and a note.
  - The curve bins add up to `n`.
  - A high-confidence error without a tag is rejected with `MISCONCEPTION_REQUIRED`.
- **Mastery.**
  - Not supported until all six conditions hold.
  - `mastery_missing` lists exactly the ones that fail.
  - Unvetted transfer items never satisfy condition 3.
- **Labs.**
  - With a Python marker present, the lab gives `uv run pytest` or `python3 -m pytest`.
  - With no language at all, it gives `TOOLCHAIN_MISSING` and creates no files; with a known language but no toolchain, it writes the lab and marks its tests `not_run`.
  - Hidden and reference files go only under `.chiron/labs/`.
- **Evidence.**
  - A PDF page count is read.
  - A fake PDF is rejected unless `accept_unverified` is set.
  - An unreadable transcription forces an `inconclusive` assessment.
- **Progress.**
  - The timeline shows deltas against the previous window.
  - Every rate shows its `n`.
  - Below n = 5, counts replace rates.
- **Resume.**
  - With no arguments and `CHIRON_PROJECT_ROOT` set, it works.
  - Due reviews come before any open activity.
  - A stale activity is listed separately.

### 20.4 Hard scenarios

Each is an end-to-end test with an injected clock.

| ID | Scenario | Expected |
| --- | --- | --- |
| H1 | Unit on a 3-day interval, recalled unaided at day 40 | S grows more than an on-time recall would give. Due date is beyond 40 days (bounded by any goal cap). |
| H2 | A far-transfer activity covering A, B and C fails, attributed only to C | Only C lapses. The intervals of A and B are unchanged. Without attribution, nothing lapses and a warning is returned. |
| H3 | Retained unit, then a `does_not_meet` assessment | Progress shows `lapsed` and not `retained`. `plan` shows it as due. Both read the same state. |
| H4 | The learner says "I know this, skip it" on a due unit | It stays due. The skill offers a 1-item retrieval. A `skipped` outcome is rejected. |
| H5 | Bottom-out reveal after an attempt | Attempt `generated`, level capped at `exposure`. Requeue for a near-identical item in the same session. Never counts toward mastery. |
| H6 | Hints recorded, context compacted, attempt recorded as `none` | Stored assistance is `hint` with rung 3, plus a warning. |
| H7 | Wrong answer at confidence 95 | Assessment without a tag is rejected. With a tag, a follow-up is due in 2 days and a second one around day 7 on a different variant. |
| H8 | Exam in 10 days, 40 due units, 20 min a day | `new` is paused. Intervals are at most 2 days. Every unit gets a retrieval on day 8 or 9. No day is over budget except reported requeues. `carried_over` stated neutrally. |
| H9 | No sessions for 23 days | Neutral opening line. Triaged plan. No new material until the backlog fits in about 3 days. No "streak", "missed" or "broke" wording (string scan of the output). |
| H10 | Two runtimes append to the same project at once | Every record survives. The derived views match a sequential replay. |
| H11 | Reviews at 00:30 local time, then the timezone changes | The study day honors `day_starts_at`. Due dates are computed in UTC from the recorded offsets. No double-counted first try. |
| H12 | A corrupt YAML file in `reviews/` | Reported in `problems`. The plan and progress still compute, excluding it, and say so. |
| H13 | `CHIRON_PROJECT_ROOT` set to a missing directory | `NO_PROJECT`, with a hint naming the variable. `--project lab` where `./lab` exists and an alias `lab` is registered gives `AMBIGUOUS_PROJECT`. |
| H14 | `lab_create` with no toolchain on PATH | Known language: lab and scaffold written, tests `not_run`, the response lists the available alternatives and one install hint. No language at all: `TOOLCHAIN_MISSING`, no files. |
| H15 | Handwritten photo with an unreadable region | The evidence records the region. An assessment that claims `full` readability with a non-empty unreadable list warns. `unreadable` forces `inconclusive`. |
| H16 | Activity created without competencies | Rejected unless `uncategorized: true`. A v1 record with no competencies is shown as uncategorized. No "general" anywhere. |
| H17 | Misconception `off-by-one` open in A and B, resolved in A | Still open in B. Mastery of B is blocked. |
| H18 | A competency with only review records, no assessment | Acquired after 3 correct trials in one session. Enters the schedule. |
| H19 | 10,000 records | Cold `plan today` under 1.5 s, warm under 300 ms. The index rebuilds after the cache is deleted. |
| H20 | Practice set where only one competency is due | Blocked set with a reason. A wrong `method_chosen` in an interleaved set records a confusion pair, which appears in the next set. |
| H21 | `item_check reveal` before any attempt | `REVEAL_BEFORE_ATTEMPT`. Nothing is revealed and nothing is recorded as a hint. |
| H22 | Goal date already past | The goal reports `overdue`. The deadline cap is lifted. The plan uses the long-term desired retention. |
| H23 | Attempt superseded after an assessment cited it | The attempt is excluded from progress and memory. The assessment is flagged `cites_superseded`. The planner proposes a reassessment. |
| H24 | Open activity untouched for 30 days, 3 reviews due | `next` is a review. The stale activity is listed under "stale", with a close suggestion. `activity_close abandoned` removes it from resume. |
| H25 | Session left open overnight, new session started | The old one is closed as `inferred` at its last event. The minutes are not inflated. |
| H26 | Agent produced 80% of a session's content | The session is tagged `passive_dominant`. The timeline counts it. The next plan is biased toward production items. |

## 21. Rollout

Each phase leaves `npm run check` green and is releasable.

| Version | Content |
| --- | --- |
| 0.2.0 | Correctness and placement. Bugs 1–14, except the FSRS-dependent 10 and 11, which get interim fixes. Project resolution and idempotent init. `activity_close`, `attempt_supersede`. Index cache. Hygiene (§15.3, §15.4). Packaging scan on docs. |
| 0.3.0 | Engine core. `fsrs.ts`, `memory.ts` and the statuses. Goals, sessions, `chiron_plan` (`next`, `today`), resume through the planner. `review_queue` becomes an alias. Simulation tests. |
| 0.4.0 | Items and honesty. Item bank, `item_check`, hints and their caps, confidence 0–100, calibration view, hypercorrection, `practice_set` with interleaving, mastery v2. |
| 0.5.0 | Labs and evidence. `lab_create`, toolchain detection, code formats, PRIMM chains, `evidence_add`, symbolic-check guidance. |
| 0.6.0 | Planning and motivation. Week horizon, timeline, weekly review flow, implementation intentions, `chiron_export ndjson` events, the six-skill set with the embedded contract, the hook, the `item-author` agent, the activation eval. |

The skill consolidation could ship earlier, with 0.3.0, if the activation eval shows the current triggers missing often. The descriptions in §17.3 do not depend on the new tools.

## 22. Risks and open questions

- **Model compliance.** The ladder and the no-reveal rule hold only as well as the host model follows the skills. The server-side reveal gate and the hint log make violations visible. They do not make them impossible. The timeline's `passive_dominant` count is the honest signal.
- **Hidden keys are not secret.** Keys and hidden tests live in the learner's own repository. That is acceptable for self-directed study, and this document states it plainly.
- **FSRS on competencies rather than cards.** Using varied probes as reviews of one competency makes the probes harder to predict than flashcard reviews. Calibration of `R` should be checked on real data once there are 500 or more first tries. If log loss is much worse than the benchmark, switch the affected units to item-level scheduling (`schedule: own`).
- **The attribution field (bug 2) depends on the assessor.** Without attribution, nothing lapses, so this fails toward a missed lapse rather than a wrong reset. The next unaided probe corrects it.
- **Tool count.** It grows from 17 to 28. Descriptions stay short, and two tools are deprecated. If hosts show tool-selection errors, merge `session_start`/`session_end` into one `chiron_session` with an `action` field.
- **Spanish triggers.** The trigger phrases cover English and Spanish only. Other languages rely on the model's paraphrase matching.
