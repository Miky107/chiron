---
name: chiron-assess
description: Assess a recorded attempt against its success condition with honest evidence and useful feedback. Use after an attempt has been recorded, or when asked to grade or evaluate work.
---

# Assess

1. Call `chiron_activity_get` to see the goal, success condition, scaffold, attempts (with the learner's confidence) and file currency. Read the referenced files.
2. **Unreadable work is inconclusive.** For a blurry photo, illegible handwriting or a missing file, set `readability: unreadable`, `outcome: inconclusive` and every dimension `not_assessed`. Ambiguous handwriting is not a math error: ask for a clearer copy.
3. All of the fields below go under `assessment`, which also needs an `evaluator` (`{kind: model | human | tool | mixed, name}`). **Judge the four dimensions** (correctness, reasoning, transfer, independent_verification), each `meets | partial | not_met | not_assessed`, with a `basis`:
   - `test_result` only when a check actually ran and you can cite it in `checks` (who ran it, status, command). Otherwise use `model_judgment`.
   - A check is any verification that really happened: a `test_run`, or a `manual_review` (e.g. a rubric applied line by line), `derivation_check`, `numeric_check` or `proof_check` done by you or the learner. `performed_at` defaults to now.
   - Assessment `confidence: high` needs at least one dimension with basis `test_result` backed by such a check; otherwise use `medium`.
   - A check that was not run is recorded as `not_run` with a reason and `executed_by: nobody`.
4. **State what was verified and what was not** (`verified[]`, `unverified[]`).
5. **Level honestly.** `partially_meets` can claim at most `guided_application`. `level_demonstrated` cannot exceed what the assistance allows (none: any; hint or pair: guided_application; unknown: explanation; generated: exposure). It also cannot exceed what the task allows (worked_example: explanation; completion: guided_application). Transfer or higher needs a transfer or investigation activity. If you are unsure how to read the work, set `interpretation_uncertain: true` and keep confidence below high.
6. **Misconceptions.** Tag each systematic error with a stable lowercase tag, reusing the tags already in use for this learner. When this work shows an earlier misconception corrected, list it in `resolved_misconceptions`, using exactly the tag recorded earlier (the tool rejects tags it has never seen). Simply not seeing the error is not enough; the work must exercise the idea.
7. **Feedback** (`feedback`) is about the task and the process, never the person. Say what is right, what is wrong and why, and how to improve. If the learner rated high confidence and is wrong, say so plainly and explain; these corrections stick. If they rated low confidence and are right, tell them so.
8. **Feed-forward.** A `partially_meets` or `does_not_meet` outcome needs at least one concrete `next_steps` entry; the tool enforces it. Each entry is `{type: review | transfer | practice | read | investigate | other, description}`. Prefer a next task over "review the topic".
9. Record execution honestly. Say where each check ran (`environment.backend`: local, remote or other). A remote run needs an `authorization` naming who approved it and the scope. A benchmark needs real metrics or an output hash.
10. Call `chiron_assessment_record`. Assessments are never overwritten: to revise one, record a new assessment with `supersedes` (the old one then stops counting). A revision must cover the same attempts, and each assessment can be revised only once: to revise again, supersede the latest revision. If the tool rejects a rule, fix the assessment; never loosen the facts.
11. Optionally ask the `assessor` agent (Claude only) for a read-only second opinion first.
12. Confirm what was saved by reading back the returned id, and mention anything in `not_recoverable`. Give the learner the feedback, then propose the next task.
