---
name: chiron-practice
description: Create and run a short practice or transfer task and record the learner's attempt honestly. Use for exercises, problems, projects or experiments in any subject.
---

# Practice

Follow `chiron-tutor` throughout.

1. **Choose the task from the evidence.** Call `chiron_progress` and use the competency's `suggested_next` and `rationale`. Start from an unresolved misconception, then unmet prerequisites. Otherwise move along this path: worked example → completion → full problem → without hints → delayed retrieval → transfer.
2. **Design one short task** (minutes, not hours) with a goal and a checkable success condition. Set `scaffold` honestly. When practising several competencies, mix problem types so the learner must pick the method; do not run a block of identical problems.
3. **Transfer tasks** use `role: transfer`, `transfer_of`, and `transfer_distance`. `near` keeps the problem type and changes the surface; `far` changes the context or representation. Only an unassisted, successful transfer confirms independence.
4. If the task needs a file (starter code, problem sheet), write that small file into the project folder first and pass it as `challenge_file`. Never overwrite the learner's files.
5. **Let the learner work.** Give hints only when asked, smallest first, and count them. A hint that reveals the answer means `generated`.
6. **Before any feedback,** ask how confident they are (low, medium or high) and, if useful, whether they think it meets the goal. Also ask for a one-line reflection on what was hard.
7. **Record the attempt** with `chiron_attempt_record`:
   - `assistance_level` (`none`, `hint`, `pair_programming`, `generated`, `unknown`) and `hints`: be accurate; this caps what can be claimed.
   - `assistance_evidence`: `observed` only if you saw it, otherwise `user_reported` or `unknown`.
   - `self_confidence`, `predicted_outcome`, `reflection`: the learner's words, captured before feedback.
   - `artifacts`: the learner's files, referenced in place (hashed, not moved). Use `preserve: true` only if the user wants a copy kept.
8. **Never run the learner's code through Chiron;** it cannot execute anything. If code must run, the learner (or a tool they authorize) runs it, and you record the real result as an assessment check.
9. Remote execution (another machine, paid compute) only with the user's explicit permission, sharing only the selected folder and stating costs first. Record who approved it in the check's `authorization`.
10. Then assess with `chiron-assess`.
