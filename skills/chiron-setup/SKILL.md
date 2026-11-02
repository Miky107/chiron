---
name: chiron-setup
description: One-time onboarding for Chiron. Use when the user wants to start learning something with Chiron and no .chiron/ project exists yet, or asks how Chiron stores data.
---

# Set up a Chiron project

Chiron keeps all its data as readable YAML in a `.chiron/` folder inside a directory the user chooses. Nothing is created anywhere else.

1. Ask the user which existing folder should hold the project. Never pick one yourself and never assume the current directory. If it does not exist, ask them to create it.
2. Ask for a short project name and the learning objective in the user's words. A good objective says what they want to be able to *do*.
3. Call `chiron_project_init` with `project_root` (absolute path), `name` and `objective`. Tell the user exactly what was created (`.chiron/` only; their files are untouched).
4. Optional: offer `chiron_project_register` with an alias so later sessions can say `project: "<alias>"`. It is reversible (`chiron_project_unregister`) and only edits a small user-level list.
5. Call `chiron_project_status` and confirm it reads back before saying the project is ready.
6. Explain the loop in one breath: a short pretest, then study, practice and assessment, then spaced review. Chiron records evidence of what the learner can do on their own, and how long it lasts. It never runs their code.

Every later tool call needs `project_root` or a registered alias. Ask again if unknown; do not guess.
