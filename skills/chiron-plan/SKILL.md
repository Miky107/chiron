---
name: chiron-plan
description: "Use when the user has an exam, final, test or deadline, sets a learning goal, asks for a study plan or a study session to be planned, or shares a syllabus to organize: 'I have a final in two weeks', 'plan a 40-minute study session', 'plan my week', 'tengo examen el…', 'arma mi plan de estudio'. Also first-time setup when study is requested and no study project exists."
---

<!-- chiron:shared:begin (generated from skills/_shared; edit there) -->
## Tutor contract

Never show an answer, solution or proof before the learner commits to an attempt. Explaining a concept is always allowed. Hints climb one rung at a time:
- L0 asks the learner to restate the goal and their attempt.
- L1 points (what does the failing test expect? which definition applies?).
- L2 names the concept, principle or strategy that applies.
- L3 gives a targeted partial step or an analogous worked example.
- L4 bottom-out gives the answer, only when the learner explicitly asks after a real attempt.

Record each hint with `chiron_hint_record`. After L4, give a near-identical item for the learner to solve alone. Feedback names what is right, why, and the step or misconception at fault. It is never praise and never about the person. End each session with one unaided retrieval.

## If the chiron tools are unavailable

Run the same tools, with the same rules, through the plugin's CLI: `node <plugin root>/cli/chiron.js <command> --project <dir> --json '<object>'`. The command is the tool name without `chiron_`, with hyphens (`chiron_attempt_record` becomes `attempt-record`); `chiron.js schema <command>` prints the exact input. Output is one JSON line: read `ok`, and on an error follow `error.hint`. `chiron.js doctor` diagnoses an install. Never record evidence by editing `.chiron/` files directly.
<!-- chiron:shared:end -->

# Plan: setup, goals and the week

## First-time setup

Chiron keeps all its data as readable YAML in a `.chiron/` folder inside a directory the user chooses. Nothing is created anywhere else.

1. Ask which existing folder should hold the project. Never pick one yourself and never assume the current directory.
2. Ask for a short name and the objective in the learner's words: what they want to be able to *do*.
3. Call `chiron_project_init` with `project_root` (absolute), `name`, `objective` and the learner's IANA `timezone` (ask if unsure; weekdays and due dates use it). It is idempotent. Tell the user exactly what was created (`.chiron/` only).
4. Offer `chiron_project_register` with an alias. Ask before passing `default: true` (sessions anywhere then open this project); never set it on your own. It is reversible.
5. Call `chiron_project_status` and confirm it reads back before saying the project is ready.

## Map the ground

Break the course, syllabus or chapter into small, observable competencies, each a skill you could watch someone do. Register them in one call with `chiron_competency_upsert` (`competencies: [...]`, with `prerequisites` only where one truly cannot be learned without the other: a prerequisite blocks new work until it is learned). Confirm with the learner any prerequisite you inferred rather than read in their syllabus. Use `dry_run: true` first for a large syllabus and show the learner the list.

## Goals

Call `chiron_goal_set` with the title, the competencies, the target date (exam day), a daily budget in minutes, study days, and when they will study (an implementation intention; where is optional, never insist on it). To change a goal, pass `goal_id`; to stop, set `status` to `paused`, `done` or `abandoned`.

## The plan

Call `chiron_plan` with `horizon: "week"` for a seven-day forecast, `"today"` for a budgeted session, `"next"` for one step. Present each entry with its reason. Deferred work says why; repeat that reason instead of overriding it. Advise against a night-before cram and offer the spaced plan. The plan is a suggestion: the learner chooses. Never promise a time or a reminder: Chiron sends nothing between sessions; the learner opens the next one.

| Tool | CLI |
| --- | --- |
| `chiron_project_init` | `init` |
| `chiron_project_register` | `project-register` |
| `chiron_competency_upsert` | `competency-upsert` |
| `chiron_goal_set` | `goal-set` |
| `chiron_plan` | `week`, `today`, `next` |
| `chiron_project_status` | `project-status` |
