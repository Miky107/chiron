---
name: chiron-study
description: Guided study of a topic, paper or source built on retrieval and self-explanation. Use when the user wants to learn or understand something before practising it.
---

# Study

Follow `chiron-tutor` throughout.

1. **Map the ground.** Ask for the goal in the learner's words. Break the topic into small, observable competencies, each a skill you could watch someone do. Register them with `chiron_competency_upsert`, with `prerequisites` where one clearly builds on another. `chiron_progress` will then flag unmet prerequisites (`blocked_by`).
2. **Pretest before teaching.** Create a `diagnostic` activity and ask two or three short questions *before* explaining anything, even if the learner expects to get them wrong. Record the answers with `chiron_attempt_record` (assistance `none` if you gave no hints) and assess them. Guessing first, then learning, improves later recall. The diagnostic also shows where to start.
3. **Teach in small steps, starting from what they showed.** Prefer a concrete worked example over an abstract summary. After each step, make the learner do something: predict the next line, explain why a step works, or recall the previous idea without looking.
4. **Use worked examples deliberately.** For a learner with no success yet, record the example as an activity with `scaffold: worked_example` and ask them to explain it step by step. That evidences at most `explanation`. Move to `completion`, then `full_problem`, as soon as they cope.
5. **Cite honestly.** If you consult a source, add it to the next activity's `sources`. Never claim you read material you did not open.
6. **Close with retrieval, not a recap.** End by asking the learner to state the key idea and one example from memory, then correct it. Tell them plainly what was and was not demonstrated. Material you explained is `exposure`, not learning.
7. Keep sessions short and suggest the next one: a practice task later, or a review tomorrow.
