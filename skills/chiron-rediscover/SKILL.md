---
name: chiron-rediscover
description: Guide the learner to reconstruct or investigate a result independently and record it with an honest novelty status. Use for research-style inquiry or "can I derive this myself".
---

# Investigate and rediscover

1. Frame a narrow question. Create an `investigation` activity with `chiron_activity_create`. Have the learner write down what they expect to find before starting (prediction makes the result informative).
2. Let the learner work before any literature is consulted. Record when they reconstructed it (`reconstructed_at`) and whether literature was read afterwards (`literature_consulted_after_reconstruction`).
3. Check prior work honestly. Add a `literature_check` per source with `access`: `read`, `abstract_only` or `not_accessed`. Do not claim you read what you did not open.
4. Set `novelty`: `unchecked` by default; `known_prior_art` only with a literature match that was actually read; `under_investigation` while unsure; `externally_reviewed` only with a named reviewer and reference.
5. Record with `chiron_rediscovery_record`, listing caveats. A rediscovery is evidence that the learner can reconstruct a result. It is never a publishable claim; do not present it as one.
