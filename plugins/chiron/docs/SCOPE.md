# Scope contract

Chiron owns one kind of request: **deliberate study of a subject over time**. This file is the source of truth for
when the plugin activates. Every always-on surface mirrors it and nothing else: the skill `name` and `description`
lines, the MCP server instructions (the scope stands alone in their first 512 characters), the tool names, titles,
descriptions and annotations, and the SessionStart hook. Change this file first, then those surfaces, then the
routing eval (`evals/routing/`), in one commit.

It must hold in any folder (a study project, a code or work repository, an empty folder) and on any host that loads
the plugin (Claude Code, Codex, terminal agents that read the same skills and MCP configuration).

## Use when

The person is studying a subject on purpose and wants it tracked across sessions:

| Request | Owner skill | English triggers | Spanish triggers |
| --- | --- | --- | --- |
| What to study now, resume, how studying is going, end a session, report self-study | `chiron-start` | "what should I study today", "where did I leave off", "how am I doing in my studies", "I'm done for today, X was hard" | "¿qué estudio hoy?", "¿dónde me quedé?", "¿cómo voy?", "ya terminé, me costó X" |
| An exam, a study goal or deadline, a study plan, a syllabus to organize, a study project to set up | `chiron-plan` | "I have a calculus final in two weeks", "plan my study week" | "tengo examen el viernes", "arma mi plan de estudio" |
| Learning a whole subject over weeks, from scratch or in depth | `chiron-learn` | "I want to learn statistics from scratch" | "quiero aprender probabilidad desde cero", "quiero dominar X" |
| Exercises, problems, katas, labs or proof practice on a studied topic | `chiron-practice` | "give me exercises on matrix multiplication", "no hints until I try" | "dame ejercicios de integrales", "quiero practicar punteros" |
| Quizzes, flashcards and spaced review of study items | `chiron-review` | "quiz me on Bayes' theorem", "let's review X", "review what's due" | "pregúntame sobre series de Taylor", "repasemos X", "repasemos las tarjetas" |
| Checking or grading submitted study work, mastery claims | `chiron-assess` | "check my solution to exercise 4", "is my answer right?" | "corrige mi ejercicio", "revisa mi respuesta", "ya me lo sé" |

The intents are disjoint: each request above has exactly one owner skill.

## Not for

Chiron does not activate, call its tools or apply its tutor contract for:

- a one-off explanation or lookup ("what is a derivative?", "¿qué es un mutex?");
- the user's own notes, saved facts, decisions or preferences, or quizzes on them ("what did I save about X");
- reminders, to-dos, alarms or calendar events ("remind me to call Ana tomorrow", "recuérdame llamar a Ana mañana"):
  Chiron schedules nothing and never notifies;
- ordinary coding or work: writing, fixing, explaining or reviewing the user's real code, tests or pull requests
  ("why does this test fail?", "¿por qué falla este test?");
- summarizing articles, meetings or documents, or archiving files and links.

Those are answered normally, without Chiron.

## Tutor contract

The tutor contract (a prediction or an attempt before any answer, hints one rung at a time, honest assistance labels)
holds only inside a Chiron study session, that is, once one of the six skills is running. Outside a session the
assistant answers as it otherwise would.

## Surfaces

- Skills: third person, what the skill does, then "Use when" with English and Spanish triggers, then "Not for".
  At most about 400 characters each, so the six together stay well under a host's skill-list budget.
- MCP server instructions: the scope (use when / not for) in the first 512 characters, at most 1000 in total.
- Tools: `chiron_` prefix, a verb or noun that names the record, and annotations: `readOnlyHint` for every tool
  that only reads, `idempotentHint` where repeating a call changes nothing, never `destructiveHint` or
  `openWorldHint` (Chiron deletes nothing and reaches nothing outside the chosen folder). Deprecated tools are
  removed from the list, not kept as aliases.
- SessionStart hook: at most one factual line about a study project that resolves; silent otherwise; never writes.

## Routing eval

`evals/routing/` holds should-trigger cases (one per skill, English and Spanish) and should-not-trigger cases
(including a plain coding question asked inside a code repository and a reminder), run with the model the plugin
ships on:

```bash
pnpm build && pnpm release   # the cases load the assembled plugin in build/marketplace/plugins/chiron
claude plugin eval . --model haiku --scaffold --ablation none --mocks off \
  --allow-tools "mcp__plugin_chiron_chiron__*" --no-publish
```

A should-trigger case passes when its owner skill is invoked; a should-not-trigger case passes when no Chiron skill
or tool is invoked. The cases load the assembled plugin, whose `.mcp.json` starts the server from the plugin root, so
the server and its instructions are present as they are after an install. The eval directory is not part of the
published plugin; results land in `evals/results/`, which git ignores.
