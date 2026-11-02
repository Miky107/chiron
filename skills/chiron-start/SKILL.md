---
name: chiron-start
description: Start or resume a Chiron session. Use at the beginning of any learning session, or when the user asks where they left off or what their progress is.
---

# Start or resume

1. Confirm the project folder with the user if you do not already have `project_root` or an alias. If none is initialized, use `chiron-setup`.
2. Call `chiron_resume`. Report briefly: the last attempt and assessment, unresolved misconceptions, reviews due, the proposed next task, and the files the learner can open.
3. If a file's currency is `changed`, say the earlier assessment refers to an older version. Do not present it as current.
4. For a deeper view call `chiron_progress`. Levels are capped by the assistance used; report "independence confirmed" only when it is true. Never invent scores or percentages.
5. Report any `problems` (corrupt or unsupported records) and do not paper over them.
6. Offer the next step: continue the open activity (`chiron-practice`), review what is due (`chiron-review`), or study something new (`chiron-study`).
