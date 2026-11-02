---
name: chiron-setup
description: One-time onboarding for Chiron. Use when the user wants to start learning something with Chiron and no .chiron/ project exists yet, or asks how Chiron stores data.
---

# Set up a Chiron project

Chiron keeps all its data as readable YAML in a `.chiron/` folder inside a directory the user chooses. Nothing is created anywhere else.

1. Ask the user which existing folder should hold the project. Never pick one yourself and never use the current directory by assumption. If it does not exist, ask them to create it.
2. Ask for a short project name and the learning objective in the user's words.
3. Call `chiron_project_init` with `project_root` (absolute path), `name`, `objective`. Tell the user exactly what was created (`.chiron/` only; their files are untouched).
4. Optional: offer `chiron_project_register` with an alias so later sessions can say `project: "<alias>"`. It is reversible (`chiron_project_unregister`) and only edits a small user-level list.
5. Call `chiron_project_status` and confirm it reads back before saying the project is ready.
6. Explain the loop: study, practice, assess, review. Chiron records evidence; it never runs the learner's code.

Every later tool call needs `project_root` or a registered alias. Ask again if unknown; do not guess.
