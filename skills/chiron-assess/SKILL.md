---
name: chiron-assess
description: Assess a recorded attempt against its success condition with honest evidence. Use after an attempt has been recorded, or when asked to grade or evaluate work.
---

# Assess

1. Call `chiron_activity_get` to see the goal, success condition, attempts and file currency. Read the referenced files.
2. If you cannot read the work (blurry photo, illegible handwriting, missing file), set `readability: unreadable`, `outcome: inconclusive`, every dimension `not_assessed`. Ambiguous handwriting is not a math error: ask for a clearer copy.
3. Score the four dimensions: correctness, reasoning, transfer, independent_verification, each `meets | partial | not_met | not_assessed`, with a `basis`:
   - `test_result` only when a check actually ran and you can cite it in `checks` (who ran it, status, command). Otherwise use `model_judgment`.
   - If a check was not run, record it as `not_run` with a reason and `executed_by: nobody`.
4. Fill `verified` (what you actually confirmed) and `unverified` (what you could not). Both must be stated.
5. `level_demonstrated` cannot exceed what the assistance allows (none: up to research_inquiry; hint or pair: guided_application; unknown: explanation; generated: exposure). Transfer or higher needs a transfer or investigation activity. If you are unsure how to read the work, set `interpretation_uncertain: true` and keep confidence below high.
6. Execution honesty: record where a check ran (`environment.backend`: local, remote, other). A remote run needs an `authorization` naming who approved and the scope. A benchmark needs real metrics or an output hash.
7. List recurring errors as `misconceptions` with stable lowercase tags so they can be tracked, and add concrete `next_steps`.
8. Call `chiron_assessment_record`. Assessments are never overwritten: to revise, record a new one with `supersedes`. If the tool rejects a rule, fix the assessment; never loosen the facts.
9. Optionally ask the `assessor` agent (Claude only) for a read-only second opinion first.
10. Confirm to the user what was saved by reading back the returned id, and tell them anything in `not_recoverable`.
