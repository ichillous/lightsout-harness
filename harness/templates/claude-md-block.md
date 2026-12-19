<!-- lightsout:start (managed by lightsout-harness; edits inside this block are replaced on the next init) -->
## Lights-out harness

This repo runs the lightsout-harness: Claude plans, builds, checks and ships with no human approval steps.

- **Context (4D):** before each prompt a hook adds a small slice of the code graph, matching lessons and recent commits. Check it against the code before you rely on it.
- **Done gate:** when you finish, a hook runs the checks in `.lightsout/config.json`. If one fails you keep working. Strike 2: ask `lightsout-architect`. Strike 3: ask `lightsout-oracle`.
- **Models:** plan with `lightsout-architect` (Opus), build with `lightsout-builder` (Sonnet), search and run tests with `lightsout-scout` (Haiku), hardest calls with `lightsout-oracle` (Fable).
- **Tickets:** a pasted ticket's acceptance criteria are the agreed design. Do not stop to ask for sign-off; decide, write the decision down, and keep going.
- **Lessons:** when something broke and got fixed, write a candidate to `.lightsout/lessons/inbox/` and have `lightsout-lesson-reviewer` verify it.
- **Never:** read or print secrets, skip or delete tests to get green, force-push shared branches, or edit `.lightsout/config.json` and `.claude/settings.json` during a run.
<!-- lightsout:end -->
