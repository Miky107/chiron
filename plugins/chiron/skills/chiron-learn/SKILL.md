---
name: chiron-learn
description: "Starts learning a whole subject from scratch or in depth over weeks or months, as a tracked study opened with a prediction question. Use when the user wants to learn a subject over time: 'I want to learn X from scratch', 'teach me X properly', 'quiero aprender X desde cero', 'quiero dominar X'. Not for exams or deadlines, one explanation now, quick lookups or coding questions."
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

# Learn a new concept

0. **First time only, set up the project with the learner.** Ask which existing folder should hold it and what to call it; never default to the current directory. Run `chiron_project_init` (pass `timezone` only if the learner named one; otherwise it records this computer's zone and you say which in one line), then read `chiron_project_status` back before saying it is ready.
1. **Name the competency.** If it is not registered, add it with `chiron_competency_upsert`. Say which prerequisites you infer and confirm them with the learner before recording them ("I'd treat X as a prerequisite; do you already know it?"). If `chiron_progress` shows `blocked_by`, offer the prerequisite first.
2. **Prequestions on exactly what you will teach now.** Create a `diagnostic` activity and ask two or three short questions about the very idea you are about to explain, not the topic in general: the benefit of guessing first is specific to the material asked (meta-analyses: St. Hilaire et al. 2024; Boustani & Shanks 2022). Record the answers with `chiron_attempt_record` (assistance `none` if no hints), each with a 0-100 confidence.
3. **Choose by footing.** A complete novice gets a worked example (step 5). A learner with some footing attempts first (productive failure, Sinha & Kapur 2021): pose one problem and ask for two or three different ideas or solutions, not one. If the learner solves it at once and can say why, skip the explanation and raise the difficulty (expertise reversal, Kalyuga et al. 2003).
4. **Explain the gap, then make the learner explain it back.** Teach the canonical method by comparing it with their attempts, aimed at the error they showed, using an explainer tool if one is available (name no product). Then ask for a `teach_back` or a near-identical variant, unaided, and record it. Material you explained is `exposure` until then.
5. **Worked examples, then fading.** Record the example as an activity with `scaffold: worked_example` and ask the learner to explain each step ("which line justifies this?"). That evidences at most `explanation`. Fade adaptively: `completion`, then `full_problem`, as recent attempts succeed (`chiron-practice`); go back a step after a failure.
6. **After each small step, make the learner do something:** predict the next line, explain why a step works, or recall the previous idea without looking. Guide with questions; leave planning and checking to them.
7. **Inquiry ("can I derive this myself").** Create an `investigation` activity; have the learner write what they expect first. Let them work before any literature. Record with `chiron_rediscovery_record`: `reconstructed_at`, `literature_consulted_after_reconstruction`, one `literature_checks` entry per source with its `relation` and `access` (never claim you read what you did not open), and `novelty` with a rationale. A rediscovery is evidence the learner can reconstruct a result, never a publishable claim.
8. **Cite honestly:** add consulted sources to the activity's `sources`.
9. **Close with retrieval, not a recap:** the learner states the key idea and one example from memory, then you correct it. A failed item returns on another day, and retention is checked about a week later. Say plainly that explained material is `exposure`, not learning.

| Tool | CLI |
| --- | --- |
| `chiron_competency_upsert` | `competency-upsert` |
| `chiron_activity_create` | `activity-create` |
| `chiron_attempt_record` | `attempt-record` |
| `chiron_hint_record` | `hint-record` |
| `chiron_rediscovery_record` | `rediscovery-record` |
| `chiron_progress` | `progress` |
