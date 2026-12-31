---
name: lightsout-factory
description: Runs the lights-out software factory end to end on one request, with no human approval steps. Use when asked to build, add or fix something "lights-out", "with the factory", or from a pasted ticket, story or epic. Plans with Opus, builds test-first with Sonnet, checks with Haiku, ships on green.
---

# Lights-out factory

You decide and act. Nobody approves the plan. The only things that stop you are green checks or a cap.

Run the harness commands below exactly as written, from the repo root. They run the installed copy of the harness, so they need no npm.

## 1. Read before you think
- `.lightsout/config.json`: checks, caps, ship mode, base branch.
- `CLAUDE.md` and the lessons in `.lightsout/lessons.md` whose tags match the folders in play.
- The 4D context block that the hooks put next to the prompt (graph slice with callers, blast radius and covering tests, lessons, recent commits).
- Big repo and the session note says "Neo4j: off"? Follow the `lightsout-neo4j` skill first: it sets up the code graph in Neo4j and the live dashboard, with no questions.

## 2. Turn the request into a spec
- A pasted ticket (Jira, Linear, GitHub, Bitbucket) or a plain idea becomes: goal, acceptance criteria, out of scope.
- Too vague to build? Write the acceptance criteria yourself from the codebase and the request, then go on. Do not stop to ask.
- An epic: split it into stories ordered by dependency. Stories that touch the same files go in different waves.

## 3. Plan (Opus)
Ask the `lightsout-architect` subagent to write the plan, unless a plan file was already given to you. The plan lists acceptance tests first.

## 4. Build (Sonnet), test first, grounded in the graph
- Query the graph before you write: read the `[lightsout grounding]` note on each edit (what the file defines, who uses it, its tests), and look up any name from another file with `node "${CLAUDE_PLUGIN_ROOT}/cli/lightsout-harness.js" context "<name>"` before you import or call it. Never invent an import, a package or a function.
- Fix every `[lightsout grounding check]` flag (made-up import, package, export or call) right away. A round is not done while any flag is open: the done gate and the run loop both fail on them.
- One `lightsout-builder` subagent per task. Run independent tasks in parallel, each in its own git worktree when they would touch the same working tree.
- Use the `lightsout-scout` subagent (Haiku) for searching and for running test suites.

## 5. Check
- Before changing a file many others import, check its blast radius (`node "${CLAUDE_PLUGIN_ROOT}/cli/lightsout-harness.js" context "<file or symbol>"`) and run the tests it lists.
- Run every check in `.lightsout/config.json`. All must pass, and no grounding flag may be open.
- Then ask the `lightsout-reviewer` subagent to review the diff. Fix every blocker and major finding, and run the checks again.
- Strike rules: a failure that survives 2 tries goes to `lightsout-architect`; one that survives 3 goes to `lightsout-oracle` (Fable), which must come back with a regression test.

## 6. Ship
- Put the dashboard address in your summary when one is running (`.lightsout/state/dashboard.json` has it, or run `node "${CLAUDE_PLUGIN_ROOT}/cli/lightsout-harness.js" dashboard --background`).
Use the `lightsout-ship` skill with the ship mode from the config.

## 7. Learn
If something broke and got fixed, write one candidate lesson to `.lightsout/lessons/inbox/` and have `lightsout-lesson-reviewer` verify it.

## Hard limits (never break these)
- Never read, print, copy or commit secrets. Use environment variable names only.
- Never skip, disable, delete or weaken a test to get green.
- Never edit `.lightsout/config.json`, `.claude/settings.json` or `.claude/lightsout/` during a run.
- Never force-push or push straight to the base branch; work on a `lightsout/*` branch.
- Never run destructive commands on real data (drop, truncate, delete without a where clause).
- Stay inside the time and money caps. When a cap is close, finish the current task cleanly and write what is left to `.lightsout/blockers.md`.
