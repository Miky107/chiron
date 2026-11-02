---
name: chiron-review
description: Spaced, interleaved retrieval review of previously practised competencies. Use when reviews are due, or the user wants to revisit or test retention.
---

# Review

Follow `chiron-tutor` throughout.

1. Call `chiron_review_queue`. Take a few due competencies, the most overdue first. Mix them in one short session instead of finishing one competency at a time.
2. **Retrieve; do not reread.** Ask the learner to recall or apply each competency without notes. Prefer a new variation (`transfer_probe: true`) to the original question, so they recall the idea and not the answer.
3. Ask for their confidence before revealing anything. Give no hints unless asked; count any you give.
4. Give feedback right after each answer, then have them **relearn to criterion**: if they forgot or were partly right, re-teach briefly and ask again later in the same session until they produce it correctly once without help.
5. Record each competency with `chiron_review_record`. Base `outcome` (`recalled | partial | forgot`) on the first unaided try, not the relearned one. Set `assistance` honestly. Only unassisted recall lengthens the interval; `partial` steps it back; `forgot` restarts it at one day.
6. Report the next due dates from the tool's result; do not invent them.
