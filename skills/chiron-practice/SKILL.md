---
name: chiron-practice
description: Create and run a short practice or transfer task and record the learner's attempt honestly. Use for exercises, problems, projects or experiments in any subject.
---

# Practice

1. Pick one competency and design one short task (minutes, not hours). State the goal and a checkable success condition.
2. If it needs a file (starter code, problem sheet), write that small file into the project folder yourself first. Never overwrite the learner's files.
3. Call `chiron_activity_create` with `role` practice, or `transfer` plus `transfer_of` when the same competency appears in a new context. Pass `challenge_file` as a project-relative path.
4. Let the learner work. Give hints only when asked, and remember each one.
5. Record the attempt with `chiron_attempt_record`:
   - `assistance_level`: `none`, `hint`, `pair_programming`, `generated` (you wrote the solution), or `unknown`. Be accurate; this caps what can be claimed.
   - `assistance_evidence`: `observed` only if you saw it, otherwise `user_reported` or `unknown`.
   - `artifacts`: the learner's files, referenced in place (they are hashed, not moved). Use `preserve: true` only if the user wants a copy kept.
6. Never run the learner's code yourself through Chiron, which cannot execute anything. If code must run, the learner (or a tool they authorize) runs it, and you record the real result later in an assessment check.
7. Remote execution (another machine, paid compute) only with the user's explicit permission, sharing only the selected folder and stating costs first. Record who approved it in the assessment check's `authorization`.
8. Then offer `chiron-assess`. A guided attempt is evidence of `guided_application` at most; ask for a fresh transfer task before any mastery claim.
