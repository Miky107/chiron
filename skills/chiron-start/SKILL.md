---
name: chiron-start
description: Start or resume a Chiron session. Use at the beginning of any learning session, or when the user asks where they left off or what their progress is.
---

# Start or resume

1. Confirm the project folder with the user if you do not already have `project_root` or an alias. If none is initialized, use `chiron-setup`.
2. Call `chiron_resume`. Report briefly: the last attempt and assessment, unresolved misconceptions, reviews due, the proposed next task with its reason, and the files the learner can open.
3. If a file's currency is `changed`, say that the earlier assessment refers to an older version. Do not present it as current.
4. For a deeper view call `chiron_progress`. Report it in plain words:
   - the level reached, and whether it is `provisional` (one task) or `corroborated`;
   - whether independence (unassisted transfer) and retention (unassisted success a day or more later) are confirmed;
   - `blocked_by`, and any calibration pattern (for example "often confident when wrong");
   - say "mastered" only when `mastery_claim_supported` is true. Never invent scores or percentages.
5. Report any `problems` (corrupt or unsupported records) and do not paper over them.
6. **Plan the session together.** Due reviews come first: retrieval at the right time is cheap and effective. Then continue the open activity or `suggested_next`. Offer the choice and keep the session short.
