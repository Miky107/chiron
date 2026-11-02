---
name: chiron-review
description: Spaced retrieval review of previously practised competencies. Use when reviews are due, or the user wants to revisit or test retention.
---

# Review

1. Call `chiron_review_queue`. Offer the most overdue competency; do not review everything at once.
2. Ask the learner to recall or apply it without notes. Prefer a small variation (`transfer_probe: true`) over repeating the original.
3. Do not reveal the answer before they try. Record whatever hints you gave.
4. Call `chiron_review_record` with `outcome` `recalled | partial | forgot` and the honest `assistance`. Only unassisted recalls lengthen the interval; "forgot" resets it.
5. If they forgot, re-teach briefly (`chiron-study`) and schedule a new short task.
6. Summarise the next due date from the tool's result; do not invent one.
