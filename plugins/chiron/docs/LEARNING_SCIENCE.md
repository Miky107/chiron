# Learning science behind Chiron

This document maps the research Chiron relies on to the rules it enforces and the procedures its skills follow. It also states where the evidence is weaker than the rule, so the heuristics are not mistaken for laws.

Sources marked **(verified)** were checked against the publisher for this revision. The others are standard references in the field, cited from the literature as usually reported. Check them before quoting.

## 1. Performance during practice is not learning

The most important idea in Chiron. Fluent performance during practice, especially with help, often fails to predict what remains later or transfers. Conditions that slow practice down (spacing, interleaving, retrieval, generation) frequently improve long-term retention and transfer. These are "desirable difficulties".

- Soderstrom, N. C., & Bjork, R. A. (2015). Learning versus performance: An integrative review. *Perspectives on Psychological Science*, 10(2), 176–199. doi:10.1177/1745691615569000 **(verified)**
- Bastani, H., et al. (2025). Generative AI without guardrails can harm learning: Evidence from high school mathematics. *PNAS*, 122(26), e2422633122 (correction: e2518204122) **(verified)**. In a field experiment, unrestricted GPT-4 access raised practice performance by 48% but lowered later unassisted exam performance by 17%. A tutor version that gave hints instead of answers raised practice by 127% and largely removed the harm.

**In Chiron**

- Every assessment records the assistance used. The demonstrated level is capped by it: hint or pair programming reaches at most `guided_application`, `unknown` at most `explanation`, and generated work at most `exposure`.
- Activities record their `scaffold`. A worked example evidences at most `explanation`; a completion problem at most `guided_application`.
- The tutor gives hints, never solutions, unless asked. Hints are counted, and a bottom-out hint counts as `generated`.
- `retention_confirmed` and `independence_confirmed` are reported separately from the level, because a level reached once with help says little about either.

## 2. Retrieval practice

Recalling information strengthens it more than restudying it, and the effect grows with delay.

- Roediger, H. L., & Karpicke, J. D. (2006). Test-enhanced learning. *Psychological Science*, 17(3).
- Rowland, C. A. (2014). The effect of testing versus restudy on retention: A meta-analytic review. *Psychological Bulletin*, 140(6).
- Adesope, O. O., Trevisan, D. A., & Sundararajan, N. (2017). Rethinking the use of tests: A meta-analysis of practice testing. *Review of Educational Research*, 87(3).

**In Chiron:** sessions end with recall, not a recap (the tutor contract embedded in every skill). Reviews ask for recall without notes and prefer new variations (`transfer_probe`), so that the idea is retrieved rather than the answer.

## 3. Spacing and successive relearning

Distributed practice beats massed practice. The best gap grows with how long the material must be retained. Successive relearning combines the two: retrieve until correct, then come back at expanding intervals. It produces durable retention at low cost.

- Cepeda, N. J., et al. (2006). Distributed practice in verbal recall tasks. *Psychological Bulletin*, 132(3).
- Cepeda, N. J., et al. (2008). Spacing effects in learning: A temporal ridgeline of optimal retention. *Psychological Science*, 19(11).
- Rawson, K. A., & Dunlosky, J. (2011). Optimizing schedules of retrieval practice for durable and efficient learning: How much is enough? *Journal of Experimental Psychology: General*, 140(3), 283–302. doi:10.1037/a0023956
- Rawson, K. A., & Dunlosky, J. (2022). Successive relearning: An underexplored but potent technique for obtaining and maintaining knowledge. *Current Directions in Psychological Science*, 31(4), 362–368. doi:10.1177/09637214221100484

**In Chiron**

- Each review unit carries an FSRS-6 memory state (difficulty and stability). Its due date is the day predicted recall falls to the retention target: 0.9 by default, or the highest target among the active goals that include it. Intervals are whole days with a small deterministic fuzz, capped at 365.
- Only first tries move the state: a retry on the same study day is recorded but not counted. Assisted recall counts as a weaker grade, never as an unaided success.
- `chiron_review_record` returns that single FSRS due date.
- `chiron-review` relearns to criterion within the session, but records the outcome of the first unaided try.

**Limits:** Chiron uses the published FSRS-6 default parameters (Ye, J., Su, J., & Cao, Y. (2022). A stochastic shortest path algorithm for optimizing spaced repetition scheduling. *KDD '22*. doi:10.1145/3534678.3539081) and does not fit them to the learner: fitting needs far more reviews than a single learner's competencies produce. The outcomes view reports how well the model's predicted recall matched what happened (`calibration_4w`, from 50 predictions in four weeks), so a poor fit is visible.

## 4. Interleaving

Mixing problem types makes learners choose the method, not just execute it. This improves later discrimination, especially for similar-looking categories and math problems.

- Rohrer, D., & Taylor, K. (2007). The shuffling of mathematics problems improves learning. *Instructional Science*, 35.
- Brunmair, M., & Richter, T. (2019). Similarity matters: A meta-analysis of interleaved learning and its moderators. *Psychological Bulletin*, 145(11).

**In Chiron:** `chiron-practice` and `chiron-review` mix competencies instead of blocking them.

**Limits:** the benefit depends on the material. Brunmair & Richter found a moderate overall effect (g ≈ 0.42), about g ≈ 0.34 for mathematics, and a negative effect for word lists. It is weaker or reversed for very dissimilar categories.

## 5. Worked examples, fading and expertise reversal

Novices learn more from studying worked examples than from unguided problem solving. As skill grows, this reverses: the guidance becomes redundant and can hurt. Support should fade step by step: worked example → completion problem → full problem.

- Sweller, J., & Cooper, G. A. (1985). The use of worked examples as a substitute for problem solving in learning algebra. *Cognition and Instruction*, 2(1), 59–89.
- Sweller, J. (1988). Cognitive load during problem solving. *Cognitive Science*, 12.
- Renkl, A., & Atkinson, R. K. (2003). Structuring the transition from example study to problem solving. *Educational Psychologist*, 38(1).
- Kalyuga, S., Ayres, P., Chandler, P., & Sweller, J. (2003). The expertise reversal effect. *Educational Psychologist*, 38(1).

**In Chiron:** `scaffold` on each activity caps the level. `suggested_next` proposes a worked example after an early failure, then "the same idea as a full problem" after a scaffolded success.

## 6. Productive failure and pretesting

Trying to solve a problem before instruction, even unsuccessfully, can improve conceptual understanding and transfer. This works when the failure is followed by instruction that builds on the attempt. Pretesting before study has a similar benefit for later recall.

- Sinha, T., & Kapur, M. (2021). When problem solving followed by instruction works: Evidence for productive failure. *Review of Educational Research*, 91(5), 761–798. doi:10.3102/00346543211019105 **(verified)**. 53 studies and 166 comparisons; g = 0.36 in favour of productive failure on conceptual understanding and transfer. The effect was reversed for young children (grades 2–5) and depended on fidelity.
- Richland, L. E., Kornell, N., & Kao, L. S. (2009). The pretesting effect. *Journal of Experimental Psychology: Applied*, 15(3).
- Pan, S. C., & Carpenter, S. K. (2023). Prequestioning and pretesting effects: A review of empirical research, theoretical perspectives, and implications for educational practice. *Educational Psychology Review*, 35, 97. doi:10.1007/s10648-023-09814-5
- Slamecka, N. J., & Graf, P. (1978). The generation effect: Delineation of a phenomenon. *JEP: Human Learning and Memory*, 4(6), 592–604. doi:10.1037/0278-7393.4.6.592

**In Chiron:** a competency with no evidence gets "a short diagnostic: let the learner try before any explanation". `chiron-learn` asks prequestions before teaching, and the tutor contract embedded in every skill asks for an attempt before help.

**Limits:** this sits in tension with section 5. Chiron resolves it by attempting first, then giving a worked example if the attempt fails. Productive failure is not recommended for young children, and Sinha & Kapur also found it reversed for domain-general skills. Pretesting mainly helps the information that was pretested; its benefit for related, non-pretested material is small and inconsistent.

## 7. Feedback and feed-forward

Feedback is among the strongest influences on learning, but its effect varies widely and is sometimes negative. Feedback about the task and the process helps. Feedback about the person (praise, ego) does not, and neither do grades without comments. Good feedback answers three questions: where am I going, how am I doing, and where to next?

- Hattie, J., & Timperley, H. (2007). The power of feedback. *Review of Educational Research*, 77(1).
- Kluger, A. N., & DeNisi, A. (1996). The effects of feedback interventions on performance. *Psychological Bulletin*, 119(2). More than a third of the effects were negative.
- Shute, V. J. (2008). Focus on formative feedback. *Review of Educational Research*, 78(1).
- Butler, A. C., & Roediger, H. L. (2008). Feedback enhances the positive effects and reduces the negative effects of multiple-choice testing. *Memory & Cognition*, 36(3).
- Black, P., & Wiliam, D. (1998). Assessment and classroom learning. *Assessment in Education*, 5(1).

**In Chiron**

- Assessments carry `feedback`. Any outcome below `meets` must include a concrete `next_steps` entry; the tool rejects it otherwise.
- There are no scores, percentages or rankings anywhere.
- Skills phrase feedback around the work, never the person.

## 8. Confidence, calibration and hypercorrection

Learners are often poorly calibrated, and fluent study inflates confidence. Errors made with high confidence are, surprisingly, *more* likely to be corrected after feedback (the hypercorrection effect). Making the learner commit to a confidence judgment before feedback both measures calibration and sets up that correction. The correction is not always permanent: after a delay, corrected high-confidence errors can return, so they are worth revisiting.

- Butterfield, B., & Metcalfe, J. (2001). Errors committed with high confidence are hypercorrected. *Journal of Experimental Psychology: Learning, Memory, and Cognition*, 27(6).
- Koriat, A., & Bjork, R. A. (2005). Illusions of competence in monitoring one's knowledge during study. *JEP: LMC*, 31(2).
- Dunlosky, J., & Rawson, K. A. (2012). Overconfidence produces underachievement. *Learning and Instruction*, 22(4).
- Butler, A. C., Fazio, L. K., & Marsh, E. J. (2011). The hypercorrection effect persists over a week, but high-confidence errors return. *Psychonomic Bulletin & Review*, 18(6), 1238–1244. doi:10.3758/s13423-011-0173-y

**In Chiron**

- Attempts can carry `self_assessment` (`confidence_pct` from 0 to 100, `predicted_outcome`, `reflection`), captured before feedback. Reviews can carry `confidence_pct` too.
- Progress reports the `calibration` counts, including `high_confidence_errors` (a confident failure, or a confident answer with a recorded misconception), and flags persistent overconfidence.
- Calibration counts reviews as well (recalled as correct, forgot as an error).
- The progress view `calibration` reports, over rated first tries, a Brier score, mean overconfidence in points, a five-bin calibration curve and a four-week trend. Under 10 rated tries it shows counts only.
- A confident error (75% or more) gets two follow-ups: a retest after about 2 days, then one about a week later on a different variant.
- `chiron-assess` tells the learner plainly when a confident answer was wrong, and `chiron-review` revisits such errors later.

**Limits:** a single learner rarely reaches enough rated tries per competency for a per-competency curve; the curve is meaningful over all competencies first. Confidence is self-reported and can be anchored by the tutor's tone, so it is asked before any feedback.

## 9. Misconceptions and conceptual change

Misconceptions are often robust. They do not disappear because the correct idea was presented. Change needs the learner to see why the old idea fails and why the new one works better.

- Posner, G. J., Strike, K. A., Hewson, P. W., & Gertzog, W. A. (1982). Accommodation of a scientific conception. *Science Education*, 66(2).
- Chi, M. T. H. (2008). Three types of conceptual change. In *International Handbook of Research on Conceptual Change*.

**In Chiron**

- Misconceptions are tagged. They stay open until an assessment explicitly lists them in `resolved_misconceptions`, which requires an outcome of `meets` or `partially_meets`.
- The mere absence of an error in later work does not close one.
- An open misconception is the first priority of `suggested_next`, and it blocks a mastery claim.

## 10. Mastery learning and prerequisites

Moving on only after the prerequisites are secure, with corrective feedback in between, produces large gains. Domains have prerequisite structure: some competencies rely on others.

- Bloom, B. S. (1968). Learning for mastery; (1984). The 2 sigma problem. *Educational Researcher*, 13(6).
- Kulik, C.-L. C., Kulik, J. A., & Bangert-Drowns, R. L. (1990). Effectiveness of mastery learning programs: A meta-analysis. *Review of Educational Research*, 60(2).
- Corbett, A. T., & Anderson, J. R. (1994). Knowledge tracing: Modeling the acquisition of procedural knowledge. *User Modeling and User-Adapted Interaction*, 4(4), 253–278. doi:10.1007/BF01099821
- Doignon, J.-P., & Falmagne, J.-C. (1999). *Knowledge Spaces*. Springer.

**In Chiron**

- `competencies.yaml` can declare `prerequisites`. Progress reports `blocked_by` for prerequisites not yet applied at `guided_application`, and suggests working on them first. Each row also returns the declared `prerequisites` and `refs`, the external references on the competency and its items, passed through unchanged so another tool can link to its own material.
- `mastery_claim_supported` requires all of the following: independence (unassisted transfer), retention (delayed unassisted success), two different unassisted full problems solved at `independent_solution` or above, and no open misconception.

**Limits:** Chiron does not estimate a probability of mastery as Bayesian Knowledge Tracing does. It reports discrete evidence and the reason for each judgment. The "2 sigma" figure comes from small early studies and is not reproduced at that size in later work; VanLehn's (2011) review puts human tutoring nearer d ≈ 0.79.

## 11. Transfer

Transfer is hard to obtain and depends on distance: near (same type, new surface) versus far (new context or representation). Claims of transfer need tasks that actually differ.

- Barnett, S. M., & Ceci, S. J. (2002). When and where do we apply what we learn? A taxonomy for far transfer. *Psychological Bulletin*, 128(4).

**In Chiron:** `role: transfer` with `transfer_of` and `transfer_distance`. These fields are rejected on non-transfer tasks. Only an unassisted transfer task, fully solved (no worked example or completion scaffold) and assessed at the `transfer` level or above, confirms independence.

## 12. Self-explanation, active engagement and effective strategies

Explaining each step to oneself improves understanding. Constructive and interactive engagement beats passive reception (ICAP). Of the common study strategies, practice testing and distributed practice have the strongest evidence. Rereading and highlighting have weak evidence.

- Chi, M. T. H., et al. (1989). Self-explanations. *Cognitive Science*, 13(2).
- Bisra, K., Liu, Q., Nesbit, J. C., Salimi, F., & Winne, P. H. (2018). Inducing self-explanation: A meta-analysis. *Educational Psychology Review*, 30.
- Chi, M. T. H., & Wylie, R. (2014). The ICAP framework. *Educational Psychologist*, 49(4).
- Dunlosky, J., Rawson, K. A., Marsh, E. J., Nathan, M. J., & Willingham, D. T. (2013). Improving students' learning with effective learning techniques. *Psychological Science in the Public Interest*, 14(1).

**In Chiron:** `chiron-learn` and the tutor contract ask the learner to predict, explain and recall after every small step. Material only explained to the learner is recorded as `exposure`.

## 13. Tutoring and AI tutors

Step-based human and computer tutoring are both effective, close to each other in size (VanLehn 2011: human tutoring d ≈ 0.79, step-based tutoring systems d ≈ 0.76). Well-designed AI tutors can help, if they follow pedagogical practice instead of answering directly.

- VanLehn, K. (2011). The relative effectiveness of human tutoring, intelligent tutoring systems, and other tutoring systems. *Educational Psychologist*, 46(4).
- Wood, D., Bruner, J. S., & Ross, G. (1976). The role of tutoring in problem solving. *Journal of Child Psychology and Psychiatry*, 17(2).
- Kestin, G., Miller, K., Klales, A., Milbourne, T., & Ponti, G. (2025). AI tutoring outperforms in-class active learning: an RCT introducing a novel research-based design in an authentic educational setting. *Scientific Reports*, 15, 17458. doi:10.1038/s41598-025-97652-6 **(verified)**. Harvard physics, n = 194: the median learning gain was more than double with an AI tutor built on pedagogical best practice. The effects were measured short-term.
- De Simone, M., et al. (2025). From chalkboards to chatbots: Evaluating the impact of generative AI on learning outcomes in Nigeria. World Bank Policy Research Working Paper. hdl.handle.net/10986/43212. A teacher-guided six-week GPT-4 programme raised English results (about 0.3 SD).
- Wang, R. E., et al. (2024). Tutor CoPilot: A human-AI approach for scaling real-time expertise. arXiv:2410.03017. Tutors who had AI suggestions asked more guiding questions and gave fewer answers away. Student mastery rose by 4 points overall and by 9 points for the weakest tutors.
- Fan, Y., et al. (2025). Beware of metacognitive laziness: Effects of generative AI on learners' motivation, processes, and performance. *British Journal of Educational Technology*. doi:10.1111/bjet.13544. ChatGPT support improved an essay score but not knowledge gain or transfer, and learners offloaded planning and monitoring to the tool.
- Pardos, Z. A., & Bhandari, S. (2024). ChatGPT-generated help produces learning gains equivalent to human tutor-authored help on mathematics skills. *PLOS ONE*, 19(5), e0304013. doi:10.1371/journal.pone.0304013. Gains matched human-written hints only after self-consistency checks; a notable share of unchecked generated hints were wrong.
- Yang, C., Luo, L., Vadillo, M. A., Yu, R., & Shanks, D. R. (2021). Testing (quizzing) boosts classroom learning: A systematic and meta-analytic review. *Psychological Bulletin*, 147(4), 399–435. doi:10.1037/bul0000309. Quizzing helped most with corrective feedback and when the quiz format matched the final test.

**In Chiron:** the tutor contract embedded in every skill (`skills/_shared/tutor-contract.md`: attempt first, a five-rung hint ladder recorded with `chiron_hint_record`, a near-identical item after a bottom-out hint, closing retrieval) follows these principles, together with the Bastani guardrail result in section 1. `chiron-learn` and `chiron-practice` also ask for guiding questions over answers, leave planning and self-checking to the learner, and require generated hints and solutions to be verified before they are shown.

## 14. Assessment design

An assessment is an argument from observed evidence to a claim. The claim should not go beyond what the evidence supports, and the uncertainty should be stated.

- Mislevy, R. J., Almond, R. G., & Lukas, J. F. (2003). A brief introduction to evidence-centered design (ETS Research Report RR-03-16). Educational Testing Service.
- Biggs, J., & Collis, K. (1982). The SOLO taxonomy; Anderson, L. W., & Krathwohl, D. R. (2001). Revised Bloom's taxonomy.

**In Chiron**

- Assessments separate `verified` from `unverified` items. A dimension based on `test_result` needs a check that really ran. `interpretation_uncertain` caps confidence.
- The level ladder runs exposure → explanation → guided_application → independent_solution → transfer → research_inquiry. It is a practical ordering in the spirit of SOLO and revised Bloom, not a validated scale.

## 15. Motivation and self-regulation

Autonomy, competence and relatedness support motivation. Self-regulated learners plan, monitor and reflect.

- Ryan, R. M., & Deci, E. L. (2000). Self-determination theory. *American Psychologist*, 55(1).
- Zimmerman, B. J. (2002). Becoming a self-regulated learner. *Theory Into Practice*, 41(2).

**In Chiron:** sessions are planned *with* the learner (`chiron-start`). Every suggestion carries a `rationale` the learner can see and accept or refuse. Reflections are recorded on attempts.

## 16. What Chiron deliberately does not do

- **Learning styles.** There is no good evidence that matching instruction to a preferred "style" improves learning (Pashler, McDaniel, Rohrer & Bjork, 2008, *Psychological Science in the Public Interest*, 9(3)). Chiron does not ask for or use one.
- **Scores and rankings.** Grades without comments can undermine improvement (see section 7). Chiron reports levels, evidence and reasons instead.
- **Grading itself.** Chiron's rules check that an assessment is consistent and honest. The judgment itself comes from the host model or a human, and can be wrong.

## 17. Code practice

Reading and tracing code predicts the ability to write it. Ordering scrambled lines (Parsons problems) reaches outcomes comparable to writing in less time. A predict–run–investigate–modify–make sequence beats unstructured practice. Novices who lean on AI code generation can build an illusion of competence.

- Lister, R., et al. (2004). A multi-national study of reading and tracing skills in novice programmers. *ITiCSE-WGR '04*. doi:10.1145/1041624.1041673
- ITiCSE 2023 Working Group on Parsons problems: a review of Parsons-problem studies. repository.falmouth.ac.uk/5216/1/ITiCSE_2023_WorkingGroup_Parsons_Report.pdf
- Sentance, S., Waite, J., & Kallia, M. (2019). Teaching computer programming with PRIMM: a sociocultural perspective. *Computer Science Education*, 29(2–3). doi:10.1080/08993408.2019.1608781
- Prather, J., et al. (2024). The widening gap: The benefits and harms of generative AI for novice programmers. *ICER '24*. doi:10.1145/3632620.3671116

**In Chiron:** `chiron_lab_create` builds a lab in its own exercise folder with a format from the ladder (predict, trace, Parsons, fill the gap, modify, write against tests, kata variant, debug a seeded bug). Hidden tests and reference solutions stay under `.chiron/`, outside the learner's files. The test result only counts as `test_result` evidence when the check really ran, and the agent never writes the learner's solution.

## 18. Math and proof

Conceptual and procedural knowledge grow together. Comparing methods builds flexibility. Self-explaining the lines of a proof improves proof comprehension, and validating a proof (finding the flaw) is a separate skill from producing one.

- Rittle-Johnson, B., Schneider, M., & Star, J. R. (2015). Not a one-way street: Bidirectional relations between procedural and conceptual knowledge of mathematics. *Educational Psychology Review*, 27(4). doi:10.1007/s10648-015-9302-x
- Rittle-Johnson, B., & Star, J. R. (2007). Does comparing solution methods facilitate conceptual and procedural knowledge? *Journal of Educational Psychology*, 99(3). doi:10.1037/0022-0663.99.3.561
- Hodds, M., Alcock, L., & Inglis, M. (2014). Self-explanation training improves proof comprehension. *Journal for Research in Mathematics Education*, 45(1). doi:10.5951/jresematheduc.45.1.0062
- Weber, K. (2008). How mathematicians determine if an argument is a valid proof. *Journal for Research in Mathematics Education*, 39(4). doi:10.5951/jresematheduc.39.4.0431

**In Chiron:** `chiron_proof_ladder` turns one proof into a chain of sessions: explain each line of the worked proof, rebuild it from a faded skeleton, produce it whole, then find the flaw in a broken variant. Key-idea, reconstruction and validation items are separate item kinds with their own schedules. Symbolic answers are checked by equivalence (a computer algebra system or numeric sampling at several points), never by string match; when no check runs, the step is listed as unverified.

## 19. Training toward high performance

Expert performance comes from deliberate practice: tasks pitched just beyond the current level, immediate feedback, and repetition aimed at specific weaknesses. Fluency (speed at the same accuracy) matters for skills that are used under time pressure, and a correct but slow answer is weaker evidence of a consolidated skill. Error analysis improves when the cause of a miss is named, because a slip, a missing concept and a missing procedure need different repair. Explaining a topic to someone else (teach-back) is a retrieval and self-explanation task. Chiron carries none of these as built-in goals or benchmarks: all of it is driven by what the learner records and configures.

- Ericsson, K. A., Krampe, R. T., & Tesch-Römer, C. (1993). The role of deliberate practice in the acquisition of expert performance. *Psychological Review*, 100(3). doi:10.1037/0033-295X.100.3.363
- Binder, C. (1996). Behavioral fluency: Evolution of a new paradigm. *The Behavior Analyst*, 19(2).
- Wilson, R. C., Shenhav, A., Straccia, M., & Cohen, J. D. (2019). The eighty five percent rule for optimal learning. *Nature Communications*, 10. doi:10.1038/s41467-019-12552-4
- Fiorella, L., & Mayer, R. E. (2013). The relative benefits of learning by teaching and teaching expectancy. *Contemporary Educational Psychology*, 38(4).

**In Chiron:**

- **Timed practice.** An item or activity may carry `time_limit_s`; attempts, reviews and assessments may carry `elapsed_s` (measured seconds). A correct answer past the limit is `over_time` and is graded at most Hard: Good and Easy become Hard, and an Easy grade is not accepted for it. Without a limit nothing changes. The rule lives in `src/domain/timing.ts`.
- **Error log with cause.** Attempts, reviews and assessments may carry a `cause`: `concept`, `procedure`, `slip`, `speed`, `recall` or `other`. Per competency the recent misses (last 10) are counted by cause; a cause is dominant with at least 2 misses, and `other` is never dominant. The planner and `chiron_practice_set` prefer items that repair the dominant cause (a concept cause favours explanation and contrast items, a procedure cause favours worked or traced tasks, a speed cause favours timed items). Progress and resume show the counts and one line of advice.
- **Adaptive difficulty target.** Difficulty of an item is 0-4 from its scaffold and transfer distance. Each competency has a target (start 2). It rises one step after 2 consecutive unaided, in-time successes at or above the target and falls one step after 3 failures at or below it. Aided-correct or slow-correct results reset both runs, and work outside the target range is ignored. Settings `difficulty_start`, `difficulty_rise_after` and `difficulty_fall_after` change the defaults (2, 2, 3). Practice sets order by urgency, vetted state, cause fit, then closeness to the target.
- **Practice volume.** Minutes per competency come from ended sessions (split by trial count) plus measured seconds outside ended sessions, with the total and the last 7 days. `consecutive_days` counts study days in a row, is alive when the last study day is today or yesterday, and is reported neutrally: it is never used as a reward or penalty, and the resume opening line does not mention it.
- **Cross-project overview.** `chiron_overview` reads every registered project and returns due reviews, the next step and the last study per project in one read-only call.
- **Periodic mixed exam.** `chiron_exam_build` assembles an unaided set of vetted items across competencies (round-robin, no hints, nothing written). The learner answers without help and the results are recorded through the usual attempt, review or assessment tools, so the exam counts as unassisted evidence only when it really was.
- **Teach-back.** `teach_back` is an item kind (default 6 minutes): the learner explains the topic to a novice, and the response is judged against key ideas.
- **Standards.** A goal or competency may carry a learner-supplied `standard` (free text, optional url) naming an external benchmark. It is shown in resume. Chiron ships no benchmarks and does not compare the learner to one.

## Known heuristics in the implementation

| Rule | Value | Why that value |
| --- | --- | --- |
| Retention threshold | unassisted success ≥ 1 day after the first success | The smallest gap that separates retention from same-session performance; longer gaps are better evidence. |
| Corroboration | 2 distinct activities, fully met (`meets`), at or above the level | The minimum that is not a single observation; partly met work also shows errors, so it does not corroborate. |
| Mastery claim | independence, retention, no open misconception, and 2 distinct unassisted full problems at `independent_solution` or above | One unaided task is weak evidence; a second, different one rules out a lucky or familiar item. |
| Prerequisite met | `guided_application` or higher | Enough to build on with support. |
| Review scheduling | FSRS-6 default parameters, retention target 0.9 (or the goal's), intervals capped at 365 days | A published, well-tested memory model; too little data per learner to fit it. |
| Confidence bands | high ≥ 75%, low ≤ 40%; Brier and curve from 10 rated first tries | Below that, a score is noise and counts are shown instead. |
| Overconfidence flag | at least 2 overconfident attempts, and at least half of the rated ones | Avoids flagging a single slip. |
| Retention lapse | a `forgot` review after the last unassisted success | Successive relearning: forgetting resets the evidence until it is retrieved again. |
| Independence | unassisted, full-problem transfer task assessed at `transfer` or above | A worked or completed transfer task, or one judged below transfer, does not show independent transfer. |
| Future-time guard | times more than 5 minutes ahead are rejected; a review counts at the earlier of `performed_at` and `created_at` | A post-dated record could otherwise fake a delay and satisfy retention. |
| Confident error | high confidence and either `does_not_meet` or a recorded misconception | A specific misconception held confidently is the target of hypercorrection even inside partly correct work. |
| Inconclusive work | asks for a resubmission or reassessment, and infers nothing | Unreadable or incomplete work is no evidence either way. |
| Slow-correct cap | correct past `time_limit_s` is graded at most Hard | Speed is part of fluency, but one slow answer is a weak signal, so it lowers the grade one step and never counts as a failure. |
| Dominant error cause | at least 2 of the last 10 misses share a cause (not `other`) | Fewer is noise; older misses no longer describe the learner. |
| Difficulty target | start 2 of 0-4; up after 2 unaided in-time successes, down after 3 failures | Raising fast and lowering slowly keeps work just above the demonstrated level without punishing a bad day. |
| Consecutive study days | alive if the last day is today or yesterday | A single rest day does not reset it; it is reported as a count, not a reward. |
