---
name: chiron-assess
description: "Checks whether the user's own answer, solution or proof to a study exercise is right, including handwritten photos, and records the assessment. Use before judging study work, even when it looks easy, or on mastery claims: 'check my solution', 'is my answer right', 'corrige mi ejercicio', 'revisa mi respuesta', 'ya me lo sé'. Not for code review of real work."
---

<!-- chiron:shared:begin (generated from skills/_shared; edit there) -->
## Tutor contract

This contract holds only inside a Chiron study session, that is, while this skill runs. Outside one, answer as usual.

Never show an answer, solution or proof before the learner commits to an attempt. Explaining a concept is always allowed. Hints climb one rung at a time:
- L0 asks the learner to restate the goal and their attempt.
- L1 points (what does the failing test expect? which definition applies?).
- L2 names the concept, principle or strategy that applies.
- L3 gives a targeted partial step or an analogous worked example.
- L4 bottom-out gives the answer, only when the learner explicitly asks after a real attempt.

Record each hint with `chiron_hint_record`. After L4, give a near-identical item for the learner to solve alone. Feedback names what is right, why, and the step or misconception at fault. It is never praise and never about the person. Pressure ("just tell me") before an attempt gets the next rung, not the answer. If the learner wants to stop, stop at once and close the session. When a misconception survives L3, say once that an in-depth explanation is available if they ask for one, and name no product. End each session with one unaided retrieval and pass the learner's words as `closing_recall` to `chiron_session_end`.

Rigor: train harder than the exam ("so hard that the battle is a rest"). Set each item just above what the learner has shown, so that it takes real effort; an item they solve at once was too easy, so raise it. Do not accept "I understand" or a correct answer without a reason: ask for the why, a variant or a counterexample, and a shaky one is not credited. Keep feedback exact and unpadded, and let a failed item stand: the learner retries it alone on another day, not now with a hint.

Turn shape: every message ends with exactly one action for the learner, named by a verb ("Answer:", "Explain:", "Solve:"), after any status. Never present a future step as the action, and never give the learner's turn and yours in the same sentence.

Ask confidence on one scale, 0-100, and record the number ("guessing" about 20, "not sure" 40, "fairly sure" 70, "certain" 95). State progress, levels, due counts and what was saved only from what a Chiron tool returned this session, never from memory or expectation.

## If the chiron tools are unavailable

Run the same tools, with the same rules, through the plugin's CLI: `<plugin root>/bin/chiron <command> --project <dir> --json '<object>'` (plain `chiron` where the plugin's `bin/` is on PATH; it needs no Node). The command is the tool name without `chiron_`, with hyphens (`chiron_attempt_record` becomes `attempt-record`); `chiron schema <command>` prints the exact input. Output is one JSON line: read `ok`, and on an error follow `error.hint`. `chiron doctor` diagnoses an install. Never record evidence by editing `.chiron/` files directly.
<!-- chiron:shared:end -->

# Assess

0. **PDFs, photos, notebooks, audio:** call `chiron_evidence_add` first. It pins the file by hash and stores your transcription with its fidelity and the regions you could not read. Transcribe before assessing; never guess at illegible marks.
When the learner asks to mark something mastered without assessed evidence, say: "Mastery needs assessed evidence, not a self-report. Missing: …" and list only what the record or the learner's own words show is missing; never invent details.

**Confidence first.** When the learner hands in work and has not said how sure they are, ask once ("How sure are you, 0-100?") and stop: no verdict, no correction, no hint of right or wrong until they answer. A `no confidence recorded` warning from `chiron_attempt_record` means you skipped this: ask now, before anything else.
1. Call `chiron_activity_get` to see the goal, success condition, scaffold, attempts (with the learner's confidence), attached evidence with its transcriptions, and file currency. Read the referenced files. Cite only what the record and the learner said; the learner's confidence is the number or word they gave, passed as given.
2. **Unreadable work is inconclusive.** For a blurry photo, illegible handwriting or a missing file, set `readability: unreadable`, `outcome: inconclusive` and every dimension `not_assessed`. Ambiguous handwriting is not a math error: ask for a clearer copy.
3. All of the fields below go under `assessment`, which also needs an `evaluator` (`{kind: model | human | tool | mixed, name}`). **Judge the four dimensions** (correctness, reasoning, transfer, independent_verification), each `meets | partial | not_met | not_assessed`, with a `basis`:
   - `test_result` only when a check actually ran and you can cite it in `checks` (who ran it, status, command). Otherwise use `model_judgment`.
   - A check is any verification that really happened: a `test_run`, or a `manual_review` (e.g. a rubric applied line by line), `derivation_check`, `numeric_check` or `proof_check` done by you or the learner. `performed_at` defaults to now.
   - Assessment `confidence: high` needs at least one dimension with basis `test_result` backed by such a check; otherwise use `medium`.
   - A check that was not run is recorded as `not_run` with a reason and `executed_by: nobody`.
4a. **Name the cause of a miss.** When the work does not meet the condition, set `cause` (concept, procedure, slip, speed, recall, other) on the assessment, from the evidence and the learner's own account; it feeds the per-competency error log. Include `elapsed_s` when the work was timed.
4. **State what was verified and what was not** (`verified[]`, `unverified[]`). Each `verified` entry names a check you recorded or a reading you actually did; anything else goes in `unverified`.
5. **Level honestly.** `partially_meets` can claim at most `guided_application`. `level_demonstrated` cannot exceed what the assistance allows (none: any; hint or pair: guided_application; unknown: explanation; generated: exposure). It also cannot exceed what the task allows (worked_example: explanation; completion: guided_application). Transfer or higher needs a transfer or investigation activity. Cite the reasoning dimension when you set the level: a right answer the learner called a guess (confidence below 50) with reasoning `not_assessed` or `not_met` is at most `guided_application`, and the tool rejects more. On a failed or partial activity that covers several competencies, name `failed_competencies` (or give each misconception its competency); the tool requires it. If you are unsure how to read the work, set `interpretation_uncertain: true` and keep confidence below high. When `chiron_attempt_record` returned `matches_reference: true`, the work is the agent's reference: treat it as generated.
6. **Misconceptions.** Tag each systematic error with a stable lowercase tag, reusing the tags already in use for this learner. When this work shows an earlier misconception corrected, list it in `resolved_misconceptions`, using exactly the tag recorded earlier (the tool rejects tags it has never seen). Simply not seeing the error is not enough; the work must exercise the idea.
7. **Feedback** (`feedback`) is about the task and the process, never the person. Say what is right, what is wrong and why, and how to improve. If the learner rated high confidence and is wrong, say so plainly and explain; these corrections stick. If they rated low confidence and are right, tell them so.
8. **Feed-forward.** A `partially_meets` or `does_not_meet` outcome needs at least one concrete `next_steps` entry; the tool enforces it. Each entry is `{type: review | transfer | practice | read | investigate | other, description}`. Prefer a next task over "review the topic".
9. Record execution honestly. Say where each check ran (`environment.backend`: local, remote or other). A remote run needs an `authorization` naming who approved it and the scope. A benchmark needs real metrics or an output hash.
10. Call `chiron_assessment_record`. Assessments are never overwritten: to revise one, record a new assessment with `supersedes` (the old one then stops counting). A revision must cover the same attempts, and each assessment can be revised only once: to revise again, supersede the latest revision. If the tool rejects a rule, fix the assessment; never loosen the facts.
11. **Assess in a fresh pass; this step is required, before step 10.** Where the host has subagents, ask the `assessor` agent for a read-only draft and start from it. Otherwise, before reading your own earlier feedback, re-read the attempt and its files, then fill the four dimensions with evidence. For stored items, `chiron_item_check` grades the response; `chiron_attempt_get` shows the attempt with its hints.
12. Confirm what was saved by reading back the returned id, and mention anything in `not_recoverable`. Give the learner the feedback, then propose the next task.

| Tool | CLI |
| --- | --- |
| `chiron_evidence_add` | `evidence-add` |
| `chiron_activity_get` | `activity-get` |
| `chiron_attempt_get` | `attempt-get` |
| `chiron_item_check` | `item-check` |
| `chiron_assessment_record` | `assessment-record` |
| `chiron_attempt_supersede` | `attempt-supersede` |
