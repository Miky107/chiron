---
name: chiron-study
description: Guided study of a topic, paper or source with retrieval practice. Use when the user wants to learn or understand something before practising it.
---

# Study

1. Clarify the goal and what the user already knows with one or two quick questions (a diagnostic, not a lecture).
2. Break the topic into small, observable competencies. Register each with `chiron_competency_upsert` (slug id, name, optional prerequisites).
3. Teach in short steps. After each, ask the learner to predict, explain or recall before you reveal the answer.
4. If you consult a source, record it as a `source` on the activity you create next (title, locator). Do not claim you read material you did not open.
5. Record a short diagnostic with `chiron_activity_create` (role `diagnostic`) and the learner's answer with `chiron_attempt_record`. Label assistance honestly: `none` only if no hints were given.
6. Keep sessions short. End by stating what was and was not demonstrated; understanding explained by you is `exposure`, not mastery.
