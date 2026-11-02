---
name: chiron-review
description: Spaced, interleaved retrieval review of previously practised competencies. Use when reviews are due, or the user wants to revisit or test retention.
---

# Review

Follow `chiron-tutor` throughout.

1. Call `chiron_review_queue`. Take a few due competencies, the most overdue first. Mix them in one short session instead of finishing one competency at a time.
2. **Retrieve; do not reread.** Ask the learner to recall or apply each competency without notes. Prefer a new variation (`transfer_probe: true`) to the original question, so they recall the idea and not the answer.
3. Ask for their confidence (`low | medium | high`) before revealing anything, and record it as `confidence`. Give no hints unless asked. If you give one, record `assistance: hint`; if you give the answer away, the outcome is `forgot`.
4. Give corrective feedback right after every answer, right or wrong, and phrase the correction as the task itself (the answer they should be able to retrieve). Then have them **relearn to criterion**: if they forgot or were partly right, re-teach briefly and ask again later in the same session until they produce it correctly once without help.
5. Record each competency with `chiron_review_record`. Base `outcome` (`recalled | partial | forgot`) on the first unaided try, not the relearned one. Set `assistance` honestly. Only unassisted recall lengthens the interval; `partial` steps it back; `forgot` restarts it at one day.
6. Report the next due date from `next_review` in the tool's result (or `chiron_review_queue` with `include_not_due: true`); do not invent dates. A confident error that was corrected can return later: make sure it comes back in a future review.
