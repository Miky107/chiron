---
name: chiron-practice
description: "Gives practice exercises, problems, katas, labs and proofs on a subject the user studies, and tracks their attempt with hints only. Use when the user asks for exercises or practice: 'give me exercises on X', 'no hints until I try', 'dame ejercicios de X para practicar', 'quiero practicar X'. Not for quizzes or flashcards, nor for writing, fixing or reviewing real code."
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

# Practice

1. **Choose from the evidence.** `chiron_plan` (`horizon: "next"`) or `chiron_progress` gives `suggested_next` with a reason. Start from an unresolved misconception, then unmet prerequisites; otherwise move along worked example → completion → full problem → without hints → delayed retrieval → transfer.
2. **Stored items.** `chiron_practice_set` returns a short interleaved set; when an entry says to name the method first, ask "which method?" before the solution. Grade each response with `chiron_item_check`: it never shows the key. exact, numeric, choice and order items get a verdict and, when wrong, a requeue; rubric and tests items get no verdict: you judge them against the keys that come back for you only, and nothing is requeued for you. `reveal: true` works only after a non-blank try, is logged as a bottom-out hint and always requeues a variant. Pass `session_id` (and the learner's `confidence_pct`) so each verdict or reveal is recorded as the item's review; then do not call `chiron_review_record` for the same answer. Even a warm-up item gets a short activity so the attempt has somewhere to go.
3. **Write items** with `chiron_item_upsert`: a prompt, a check key (exact, numeric, choice, order, tests or rubric), a variant `family` and `surface` features. Agent-written items stay unvetted until the learner has tried them; vet one only after its key held up on a recorded answer. The prompt must describe how it is really graded (only tests items run hidden cases). Where the host has the `item-author` agent, delegate variant, Parsons and seeded-bug items to it; otherwise follow the same steps here and verify each key yourself before storing it.
4. **Code labs.** `chiron_lab_create` with a format (predict_output, trace, parsons, fill_gap, modify, write_to_tests, kata, debug, primm). It writes the learner files to a lab folder, keeps hidden tests and the reference under `.chiron/labs`, and returns the test command. Confirm the folder with the learner before the first lab or init. Open with `learner_brief`: the file path, the spec and the command they can run. Never print hidden or reference paths, hidden test names or what they check, and never put reference or hidden content into a Bash command, a Write, or any file outside `.chiron/labs`. To check the work, run `hidden_test_command` (with the learner's permission, under `set -o pipefail` if you pipe it) and report only anonymized counts ("3 of 5 hidden cases pass"), then record the real result as a check. Never write the learner's solution, never touch their real project.
5. **Proofs.** `chiron_proof_ladder` turns one proof into explain → rebuild from a faded skeleton → produce → find the flaw, one stage per session, plus key-idea, reconstruction and validation items. Check algebraic steps by equivalence (computer algebra or numeric sampling), never by string match.
6. **One-off tasks.** Otherwise create one short activity with `chiron_activity_create`: a goal, a checkable success condition and an honest `scaffold`. Transfer tasks use `role: transfer`, `transfer_of` and `transfer_distance`. Mix problem types across competencies so the learner must pick the method.
7. **Let the learner work.** Hints only when asked, one rung at a time, each with `chiron_hint_record`. After a wrong attempt, the first reply is a question (L0) or a pointer (L1), not the fix. Never skip a rung, and record every hint, including L0. "Just give me the answer" gets the next rung and a retry; give the bottom-out answer only when they ask again, and record it as L4. Prefer guiding questions to explanations, and leave planning and self-checking to the learner. Verify any hint, example or solution you generate (run it, recompute it, re-derive it) before showing it: a wrong hint teaches the error.
8. **Before feedback,** ask their confidence (0-100) and a one-line reflection in their own words; never write the reflection for them. Record with `chiron_attempt_record`: the stored item's id in `item_id` (never in `activity_id`); assistance as `unknown`/`unknown` unless you saw the help or the learner told you (then `user_reported`, quoting them in `assistance_notes`); `fidelity: verbatim` only for the learner's exact text; and `artifacts` referenced in place. Then assess with `chiron-assess`.
9. **Pitch, time and cause.** `chiron_practice_set` entries carry `difficulty`, `target_difficulty`, `time_limit_s` and `target_cause`; the set's `focus` says which cause it repairs. Pick and write items at or just above the competency's difficulty target (`chiron_resume` or `chiron_progress` show it). For a skill that must be fluent, set `time_limit_s` on the item or activity and record `elapsed_s` (measured, never guessed) on the attempt; a correct answer past the limit is graded at most Hard. When an answer is wrong, ask what went wrong and record `cause` (concept, procedure, slip, speed, recall, other) from the learner's account; leave it out when unclear. A `teach_back` item asks the learner to explain the idea to a novice; judge it against its key ideas.
10. **Mixed exam.** When the learner wants a periodic check or the plan calls for one, `chiron_exam_build` returns an unaided mixed set of vetted items (no hints, nothing written). Give it without help, record each answer as usual, and say plainly if any help was given.
11. Remote execution only with the user's explicit permission, stating costs first; record who approved it.

| Tool | CLI |
| --- | --- |
| `chiron_practice_set` | `quiz` |
| `chiron_exam_build` | `exam` |
| `chiron_item_check` | `item-check` |
| `chiron_item_upsert` | `item-upsert` |
| `chiron_lab_create` | `lab-create` |
| `chiron_proof_ladder` | `proof-ladder` |
| `chiron_hint_record` | `hint-record` |
