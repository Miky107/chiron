# Learning science digest for the learning engine

Status: research input for `docs/design/learning-engine.md`. Revised 2026-11.

This digest selects the findings that change what Chiron computes, schedules or refuses to do. It is not a literature review. Each section gives the finding, its strength, the sources, and the design rule it implies. Section 27 maps the rules to sections of the design.

`docs/LEARNING_SCIENCE.md` stays the learner-facing explanation of the rules Chiron enforces today. This file is the evidence base for the next version. Once the engine ships, the two should be merged into one document.

## How to read the ratings

| Rating | Meaning |
| --- | --- |
| **A** | Several meta-analyses or large randomized trials agree. Safe to make it a default. |
| **B** | One meta-analysis, or consistent trials with real moderators. Make it a conditional default. |
| **C** | Correlational data, single studies, or practitioner evidence. Use it as a heuristic, and expose it as one. |
| **D** | A framing concept. Useful for design, but not an effect you can measure. |

Effect sizes come from the cited abstracts and meta-analyses. Lab effects overstate what happens in the field. Read them as the direction and rough magnitude of an effect, never as a promised gain. Some figures came from secondary summaries and are marked "check". Verify those against the full text before quoting them outside this repository.

---

## 0. The one idea everything else serves

Durable learning comes from effortful retrieval and generation, spread over time, with corrective feedback, on varied problems, at a difficulty matched to the learner's current expertise in that specific skill.

Learners misjudge their own learning. They prefer what feels fluent: rereading, blocked practice, being told the answer. An unconstrained AI assistant supplies that fluency. It raises performance during practice and lowers later unaided performance (section 22).

The engine therefore has four jobs:

1. Decide what to practice and when.
2. Make the learner do the cognitive work.
3. Measure learning only through delayed, unaided, transfer-inclusive checks.
4. Keep the habit alive without coercion.

Dunlosky et al. 2013 rated practice testing and distributed practice as high utility. They rated interleaving, self-explanation and elaborative interrogation as moderate, and rereading, highlighting and summarizing as low. https://doi.org/10.1177/1529100612453266

## 1. Practice performance is not learning (A)

- **Roediger & Karpicke 2006:** restudy beats testing at 5 minutes, and testing beats restudy at 1 week. https://doi.org/10.1111/j.1467-9280.2006.01693.x
- **Soderstrom & Bjork 2015:** an integrative review of the learning–performance distinction. https://doi.org/10.1177/1745691615569000
- **Deslauriers et al. 2019 (PNAS):** active learning produced more learning and a lower feeling of learning. Actual and perceived learning were anticorrelated. https://doi.org/10.1073/pnas.1821936116
- **Bastani et al. 2025 (PNAS):** an unrestricted chat model raised practice scores by 48% and lowered unassisted exam scores by 17%. https://doi.org/10.1073/pnas.2422633122

**Rule.** Progress, mastery and the planner read only delayed, unaided outcomes. Same-session success, time spent and self-report are recorded but never count as learning.

## 2. Retrieval practice (A)

- **Adesope, Trevisan & Sundararajan 2017:** 272 effects. Practice testing beats restudy, g ≈ 0.51, and beats no activity, g ≈ 0.93. The effect holds in classrooms (0.67) as well as labs (0.62). It also appears on transfer measures (0.53). https://doi.org/10.3102/0034654316689306
- **Yang et al. 2021:** 222 classroom studies, 48,478 students, g ≈ 0.50. https://doi.org/10.1037/bul0000309
- **Karpicke & Blunt 2011:** retrieval beat concept mapping, including on inference questions. https://doi.org/10.1126/science.1199327

**Rule.** Every session and every topic starts with an unaided attempt (recall, predict, solve, write) before any re-exposure. Prefer production over recognition. No answer is shown before the learner commits to an attempt.

## 3. Spacing and successive relearning (A)

- **Cepeda et al. 2006:** 317 experiments. The spacing effect is robust. https://doi.org/10.1037/0033-2909.132.3.354
- **Cepeda et al. 2008:** N > 1,350. The best gap is about 10–20% of the retention interval for tests weeks away, falling toward about 5% for a year. A gap that is too short hurts more than one that is too long. https://doi.org/10.1111/j.1467-9280.2008.02209.x
- **Rawson & Dunlosky 2011:** reach 3 correct recalls in the first session, then relearn to 1 correct recall in each of about 3 widely spaced sessions. https://doi.org/10.1037/a0023956
- **Rawson & Dunlosky 2022:** 1 correct recall in each of 3 spaced sessions gave 68% retention at one week, against 26% for 3 correct recalls in a single session. Later relearning sessions take minutes. https://doi.org/10.1177/09637214221100484
- **Rawson, Dunlosky & Sciartelli 2013:** successive relearning raised classroom exam scores and retention weeks later. https://doi.org/10.1007/s10648-013-9240-4

**Rule.**
- Initial criterion: 3 correct recalls in the first session, with other items between them.
- Each later session: 1 correct recall.
- Items the learner fails are requeued within the same session until recalled once.
- Only the first try of a day updates the memory model. Later tries count toward the criterion only.

## 4. Memory models for scheduling (A for prediction, untested for learning outcomes)

FSRS models memory with three variables:

- difficulty D, in [1, 10];
- stability S, the number of days until recall probability falls to 90%;
- retrievability R.

From the open-spaced-repetition benchmark (about 350M reviews, about 10k collections):

| Model | Log loss | RMSE (bins) | AUC |
| --- | --- | --- | --- |
| FSRS-6 | 0.346 | 0.065 | 0.70 |
| SM-2 | 0.62–0.72 | about 0.17 | about 0.61 |

FSRS-6 wins on about 99.5% of collections. https://github.com/open-spaced-repetition/srs-benchmark

The claim that FSRS needs "20–30% fewer reviews" comes from simulations, not from trials. The evidence is about predicting recall, not about learning gains.

FSRS-6 formulas (https://github.com/open-spaced-repetition/awesome-fsrs/wiki/The-Algorithm):

- **Default weights w0..w20:** `[0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194, 0.001, 1.8722, 0.1666, 0.796, 1.4835, 0.0614, 0.2629, 1.6483, 0.6014, 1.8729, 0.5425, 0.0912, 0.0658, 0.1542]`.
- **Forgetting curve:** `R(t,S) = (1 + f·t/S)^(−w20)`, with `f = 0.9^(−1/w20) − 1`, so `R(S,S) = 0.9`.
- **Interval for desired retention r:** `I = (S/f)·(r^(−1/w20) − 1)`.
- **Initial values:** stability `S0 = w[G−1]`. Difficulty `D0(G) = w4 − e^(w5·(G−1)) + 1`.
- **Difficulty update:** `ΔD = −w6·(G−3)`, then `D' = D + ΔD·(10−D)/9`, then mean reversion `D'' = w7·D0(4) + (1−w7)·D'`.
- **Stability after a success:** `S·(e^w8·(11−D)·S^(−w9)·(e^(w10·(1−R))−1)·m + 1)`, where m = w15 for Hard, w16 for Easy, and 1 otherwise.
- **Stability after a lapse:** `w11·D^(−w12)·((S+1)^w13 − 1)·e^(w14·(1−R))`, capped at the stability before the lapse.
- **Same-day update:** `S' = S·e^(w17·(G−3+w18))·S^(−w19)`.

Because R depends on the real elapsed time, a success after a long delay grows stability more than an on-time success. Crediting the actual delay is built into the model.

**Rule.**
- Schedule with FSRS-6 defaults at a desired retention of 0.90, configurable per goal between 0.80 and 0.95.
- Fit personal weights only after about 1,000 first-try reviews. Until then, keep the defaults and say so.
- When a goal has a target date, cap gaps at about 10–20% of the days remaining, and place a final retrieval one to two days before the date.

## 5. Interleaving (B)

- **Brunmair & Richter 2019:** 59 studies. Overall g = 0.42, and g = 0.34 for math. The effect is negative for word lists. It helps when categories are similar to each other and hurts when items within one category vary a lot. https://doi.org/10.1037/bul0000209
- **Rohrer et al. 2020:** a cluster RCT in 54 classes. Interleaved 61% vs blocked 37% on a test a month later, d = 0.83. https://eric.ed.gov/?id=EJ1237752
- **Kornell & Bjork 2008:** learners rate blocking as better even when it is worse. https://doi.org/10.1111/j.1467-9280.2008.02127.x

**Rule.**
- Block briefly while first acquiring a skill. After that, interleave confusable skills only, not unrelated material.
- Every interleaved item first asks which method applies.
- Record confusion pairs (answered A when B was right) and mix those pairs more often.

## 6. Desirable difficulties and the success band (A for the components, D for the umbrella)

Spacing, interleaving, testing, generation and variation slow apparent progress and improve retention. They are desirable only when the learner can succeed with effort. Bjork & Bjork 2011: https://bjorklab.psych.ucla.edu/wp-content/uploads/sites/13/2016/04/EBjork_RBjork_2011.pdf

**Rule.** Keep the first-try success rate on reviews in a band of about 70–85%. Above the band, use harder variants, less scaffolding and transfer items. Below it, add scaffolding and pause new material. The band is a heuristic (C), so show it as one.

## 7. Generation and pretesting (B)

- **Bertsch et al. 2007:** generation, d ≈ 0.40. The effect vanishes for meaningless material. https://doi.org/10.3758/BF03193441
- **Pan & Carpenter 2023:** prequestions reliably help memory and transfer of the pretested content. https://doi.org/10.1007/s10648-023-09814-5

**Rule.** Open a new topic with 2–4 ungraded prequestions. Store each guess and its confidence, and revisit them after instruction.

## 8. Self-explanation and elaboration (A–B)

- **Bisra et al. 2018:** g = 0.55. The effect survives controlling for time on task. https://doi.org/10.1007/s10648-018-9434-x
- **Hodds, Alcock & Inglis 2014:** self-explanation training for proofs, d ≈ 0.95. The gain lasted weeks. https://doi.org/10.5951/jresematheduc.45.1.0062
- **Barbieri et al. 2023:** adding self-explanation prompts to math worked examples did not help on average. Overloaded novices may not benefit.

**Rule.**
- Use focused why-prompts ("which line justifies this step?") on a sample of correct answers, on worked examples and on proof lines.
- Grade them against key-idea rubrics.
- Fade them as expertise grows.

## 9. Worked examples, fading and expertise reversal (A for novices, B for reversal)

- **Barbieri et al. 2023:** 55 math studies, worked examples g = 0.48. https://doi.org/10.1007/s10648-023-09745-1
- **Renkl et al. 2002:** backward fading helps near transfer. https://doi.org/10.1080/00220970209599510
- **Salden et al. 2010:** adaptive fading, which fades a step when it is mastered, beats fixed fading. Fixed fading beats pure problem solving. https://doi.org/10.1007/s11251-009-9107-8
- **Kalyuga 2007:** expertise reversal. Worked examples vs problems: about +1.2 for novices and about −0.36 for experts (check). https://doi.org/10.1007/s10648-007-9054-3

**Rule.**
- Keep a separate expertise estimate for each skill, and let it choose the format: worked example plus paired problem, then completion or faded example, then open problem, then variants and transfer.
- Fade per sub-step.
- Never push a full explanation on someone who just solved the problem quickly. Offer it instead.

## 10. Cognitive load (B)

Sweller, van Merriënboer & Paas 2019: https://doi.org/10.1007/s10648-019-09465-5

**Rule.**
- Introduce one new interacting idea at a time.
- Keep explanations next to what they explain.
- Use small tasks for novices: one function, one lemma.
- Label sub-goals in long derivations.

## 11. ICAP engagement modes (B, an ordinal hypothesis)

The modes, from least to most effective:

- **Passive:** receiving.
- **Active:** manipulating.
- **Constructive:** producing something new.
- **Interactive:** co-constructing with someone else.

Chi & Wylie 2014: https://doi.org/10.1080/00461520.2014.965823

**Rule.**
- Tag each activity and attempt with its mode.
- Default to Constructive or Interactive.
- A tutoring turn should elicit a prediction, an explanation or a decision.
- If the agent wrote most of a session's content, record the session as Passive.

## 12. Mastery learning and tutoring (A; the 2-sigma claim does not replicate)

- **Kulik, Kulik & Bangert-Drowns 1990:** mastery learning, +0.52 SD, and about 0.3 on standardized tests. https://doi.org/10.3102/00346543060002265
- **VanLehn 2011:**
  - human tutoring, d = 0.79;
  - step-based intelligent tutoring systems, d = 0.76;
  - answer-only systems, d = 0.31.
  https://doi.org/10.1080/00461520.2011.611369
- **Nickow, Oreopoulos & Quan 2020:** about 0.37 SD pooled in the working paper, about 0.29 in the published version (check). https://www.nber.org/papers/w27476

**Rule.**
- Gate progress on demonstrated mastery. A skill is mastered only when the learner succeeds without hints in at least two spaced sessions, at least one of them on an unseen transfer variant.
- Give feedback at the step level.

## 13. Deliberate practice (B)

- **Macnamara, Hambrick & Oswald 2014:** deliberate practice explains about 26% of variance in games, 21% in music, 18% in sports, 4% in education, and under 1% in professions. https://doi.org/10.1177/0956797614535810

**Rule.**
- Generate drills from the error log: failed sub-skills, misconceptions and confusion pairs. Name the target of each drill.
- Never promise that hours produce mastery.

## 14. Metacognition and calibration (A)

- **Rhodes & Castel 2008:** fluency inflates judgments of learning without changing recall. https://doi.org/10.1037/a0013684
- **Rhodes & Tauber 2011:** judgments made after a delay are much more accurate, g ≈ 0.93 (check). https://doi.org/10.1037/a0021705
- **Karpicke, Butler & Roediger 2009:** most students reread rather than self-test. https://doi.org/10.1080/09658210802647009
- **Lehmann, Cornelius & Sting 2024:** learners who used AI to substitute for their own work overestimated what they learned. https://arxiv.org/abs/2409.09047

**Rule.**
- Ask for confidence before revealing correctness.
- Report the Brier score, a binned calibration curve and the overconfidence gap, once at least 10 rated items exist.
- A self-rating can add an item to the queue but never remove one.

## 15. Hypercorrection (A for the effect, B for persistence)

- **Butterfield & Metcalfe 2001:** errors made with high confidence are corrected more often after feedback. https://doi.org/10.1037/0278-7393.27.6.1491
- **Metcalfe 2017:** a review of learning from errors. https://doi.org/10.1146/annurev-psych-010416-044022
- **Butler, Fazio & Marsh 2011:** corrected errors can return after a week. https://doi.org/10.3758/s13423-011-0173-y

**Rule.**
- A high-confidence error gets immediate elaborated correction with a contrast ("you said Y; it is X because..."), a misconception tag, and a follow-up retrieval within 1–3 days, followed by one about a week later.
- A low-confidence correct answer gets a shorter interval.

## 16. Transfer (A)

- **Barnett & Ceci 2002:** a taxonomy of transfer. https://doi.org/10.1037/0033-2909.128.4.612
- **Alfieri, Nokes-Malach & Schunn 2013:** comparing cases, d ≈ 0.50. https://doi.org/10.1080/00461520.2013.775712
- **Sala & Gobet 2017, and Sala et al. 2019:** far transfer from general training is about zero. https://doi.org/10.1177/0963721417712760 · https://doi.org/10.1525/collabra.203

**Rule.**
- Each core concept has at least three surface-varied instances and a compare-two-cases task.
- Mastery checks use unseen variants.
- Make no claims about general "thinking skills".

## 17. Productive failure (B, conditional)

- **Sinha & Kapur 2021:** 53 studies, g = 0.36, and 0.37–0.58 when the design is followed closely. The benefit is conceptual and in transfer. https://doi.org/10.3102/00346543211019105

**Rule.**
- Use it only for new concepts. Never for procedures, safety-critical facts, or a learner who is already frustrated.
- Give a time-boxed invention task, allowing only hints that clarify the problem.
- Then consolidate by comparing the canonical solution with the learner's attempts.

## 18. Feedback (A for the effect, B–C for timing)

- **Wisniewski, Zierer & Hattie 2020:** d = 0.48, heterogeneous. Information-rich feedback works best. https://doi.org/10.3389/fpsyg.2019.03087
- **Kluger & DeNisi 1996:** about a third of feedback interventions lowered performance. Feedback aimed at the self was the worst. https://doi.org/10.1037/0033-2909.119.2.254
- **Butler, Karpicke & Roediger 2007:** delayed feedback helped retention on tests. https://doi.org/10.1037/1076-898X.13.4.273

**Rule.**
- Feedback says what is correct, why, and which step or misconception caused the error.
- No praise-only feedback and no feedback about the person.
- For code, run the tests and name the failing one before giving any hint in words.

## 19. Motivation and habits (A–B)

- **Howard et al. 2021:** 344 samples. Intrinsic and identified motivation predict persistence and well-being. External regulation does not predict performance and goes with lower well-being. https://doi.org/10.1177/1745691620966789
- **Lally et al. 2010:** habit automaticity took a median of 66 days (range 18–254). Missing one day did not derail it. https://doi.org/10.1002/ejsp.674
- **Gollwitzer & Sheeran 2006:** implementation intentions, d ≈ 0.65. https://doi.org/10.1016/S0065-2601(06)38002-1

**Rule.**
- Ask once for a when-and-where intention, and ask again at the end of a session.
- Default sessions last 10–20 minutes.
- Missed days carry no penalty and no streak counter.
- Shrink sessions when adherence drops.
- Every suggestion carries a reason the learner can reject.

## 20. Sleep and study timing (B for mechanisms, C for causal grade effects)

- **Okano et al. 2019:** sleep duration, quality and consistency explained about 25% of the variance in grades. Sleep on the night before the test did not. https://doi.org/10.1038/s41539-019-0055-z
- **Diekelmann & Born 2010:** https://doi.org/10.1038/nrn2762

**Rule.**
- Schedule the first review of hard new material for the next day.
- Build plans backward from the target date.
- Advise against the night-before cram, and offer a spaced plan instead.

## 21. Code practice (B for Parsons and PRIMM, C for katas)

- **Parsons problems:** learners reach outcomes comparable to writing code, in less time. Distractors can cost novices efficiency. https://repository.falmouth.ac.uk/5216/1/ITiCSE_2023_WorkingGroup_Parsons_Report.pdf · https://doi.org/10.1145/3373165.3373187
- **Tracing:** tracing skill predicts writing skill (Lister et al. 2004). https://doi.org/10.1145/1041624.1041673
- **PRIMM (predict, run, investigate, modify, make):** beat controls in a study of about 500 pupils. https://doi.org/10.1080/08993408.2019.1608781
- **AI use by novices:** Prather et al. 2024 found that struggling students accumulated an illusion of competence. https://doi.org/10.1145/3632620.3671116

**Rule.**
- The ladder for each concept runs: predict the output, trace, Parsons, fill the gap, modify, write against tests, kata variant, debug a seeded bug.
- Practice happens in a separate exercise directory. Reference solutions and hidden tests stay out of the learner's files.
- The agent never writes the learner's solution.

## 22. Math and proof (B)

- **Rittle-Johnson, Schneider & Star 2015:** conceptual and procedural understanding develop iteratively. https://doi.org/10.1007/s10648-015-9302-x
- **Rittle-Johnson & Star 2007:** comparing methods side by side builds flexibility. https://doi.org/10.1037/0022-0663.99.3.561
- **Weber 2008:** validating proofs is a separate skill. https://doi.org/10.5951/jresematheduc.39.4.0431

**Rule.**
- Schedule each item kind separately:
  - definition or statement;
  - key idea in one sentence;
  - proof reconstruction from a skeleton;
  - proof validation (find the flaw);
  - method comparison;
  - interleaved problem sets that start with method identification.
- Check symbolic answers by equivalence (computer algebra or numeric sampling), never by string match.

## 23. AI tutors: what goes wrong and what works

**What goes wrong:**
- **Bastani et al. 2025:** the base chat model gave −17% on the exam. A guarded tutor gave about zero harm with +127% in practice. https://doi.org/10.1073/pnas.2422633122
- **Fan et al. 2025:** better essays, but no gain in learning or transfer, and less self-regulation. https://doi.org/10.1111/bjet.13544
- **Pardos & Bhandari 2024:** 32% of raw model hints failed quality checks. Self-consistency brought this close to 0% for algebra. https://doi.org/10.1371/journal.pone.0304013
- **Kosmyna et al. 2025, "cognitive debt":** a small, contested preprint. Do not design from it. https://arxiv.org/abs/2506.08872
- **Wang & Fan 2025:** this widely quoted ChatGPT meta-analysis (g ≈ 0.87) is retracted. Do not cite it. https://www.nature.com/articles/s41599-025-04787-y

**What works:**
- **Kestin et al. 2025:** an AI tutor built on pedagogy principles, with pre-written solutions given to the model, gained 0.63 SD over an active-learning class. https://doi.org/10.1038/s41598-025-97652-6
- **De Simone et al. 2025:** supervised AI tutoring, +0.31 SD. https://voxdev.org/topic/education/how-ai-tutors-improved-learning-nigeria
- **Wang, Demszky et al. 2024 (Tutor CoPilot):** +4 percentage points of mastery, by asking students to explain. https://arxiv.org/abs/2410.03017

**Rule.** The tutor uses a five-rung hint ladder:

| Rung | What the tutor gives |
| --- | --- |
| L0 | Asks the learner to restate the goal and their attempt. |
| L1 | A metacognitive pointer. |
| L2 | The name of the relevant concept. |
| L3 | A targeted partial hint, or an analogous worked example. |
| L4 | The full answer ("bottom out"), only on explicit request after a genuine attempt. |

- An L4 answer is logged as assisted and followed by a near-identical item the learner solves alone.
- Explaining concepts is always allowed.
- Ground the tutor in vetted references, and verify mechanically.
- End every session with an unaided retrieval.

## 24. Measuring learning correctly

**Success metrics:**
- delayed, unaided recall and application;
- success on transfer variants;
- calibration;
- time to relearn;
- adherence to the plan the learner chose.

**Not metrics:** session counts, streaks, or accuracy during practice.

**Fields on every attempt:**
- item
- skill
- mode
- ICAP level
- highest hint rung
- confidence
- correctness
- latency
- whether it was assisted

Recording all of these makes the learner model a pure function of an append-only log.

## 25. Things Chiron deliberately does not do

- **Learning styles.** Pashler et al. 2008 found no support for them.
- **Points, badges, streaks, leaderboards.** These are controlled motivation (section 19).
- **Scores in place of evidence.** Kluger & DeNisi (section 18).
- **"Brain training" claims.** See section 16.
- **Letting self-rating remove work.** See section 14.

## 26. Caveats

- Lab effect sizes overstate effects in the field.
- The AI-tutoring trials are short and measure near-term outcomes.
- Productive failure, interleaving, and self-explanation layered on worked examples all have important moderators.
- FSRS evidence is about predicting recall, not about learning outcomes.
- The 70–85% success band, the 10–20% deadline gap and the 1,000-review fitting threshold are engineering choices informed by the evidence, not findings themselves.

## 27. Rules ranked, with their place in the design

Ranked by expected impact × strength of evidence. Section numbers on the right refer to `docs/design/learning-engine.md`.

| # | Rule | Design section |
| --- | --- | --- |
| 1 | Retrieval first; no answer before the learner commits | 6, 8 |
| 2 | Successive relearning: 3 correct recalls, then 1 per spaced session, with in-session requeue | 9 |
| 3 | FSRS-6 scheduling at 0.90 retention, capped by the deadline | 9 |
| 4 | Hint ladder L0–L4; bottom-out is logged and followed by a near-identical item | 8 |
| 5 | Measure only delayed, unaided, transfer-inclusive work | 10, 13 |
| 6 | Mastery = 2 spaced unaided sessions including an unseen transfer variant, plus 3 relearning sessions | 10 |
| 7 | Confidence × correctness; hypercorrection follow-up | 11 |
| 8 | Calibration curve shown to the learner; self-rating only adds items | 11 |
| 9 | Per-skill expertise picks the format; adaptive fading | 7 |
| 10 | Interleave confusable skills with method identification; track confusion pairs | 7 |
| 11 | Step-level elaborated feedback; mechanical verification | 12, 13 |
| 12 | ICAP tagging; flag sessions where the agent wrote most of the content | 5, 8 |
| 13 | Prequestions before new topics | 6 |
| 14 | Targeted self-explanation prompts, faded with expertise | 6, 13 |
| 15 | Drills from the error log | 7 |
| 16 | Code ladder in a separate lab | 12 |
| 17 | Math and proof item kinds scheduled separately | 13 |
| 18 | Productive failure for new concepts only | 6 |
| 19 | At least three surface variants plus a compare-cases task | 10 |
| 20 | Under time pressure, rank by risk × importance × prerequisite weight; pause new material first | 7 |
| 21 | Keep review success at about 70–85% | 7 |
| 22 | Implementation intentions, short sessions, no penalty for missed days | 14 |
| 23 | Autonomy: the learner chooses; every suggestion has a reason | 7, 14 |
| 24 | Plans are aware of sleep and deadlines | 7 |
| 25 | An append-only log is the source of truth; derived state can be recomputed | 4 |
