<!-- lightsout:start (managed by lightsout-harness; edits inside this block are replaced on the next init) -->
## Lights-out harness

This repo runs the lightsout-harness: Claude plans, builds, checks and ships with no human approval steps.

- **Context (4D):** before each prompt a hook adds a small slice of the code graph (callers, blast radius, covering tests, hot spots), matching lessons and recent commits. Check it against the code before you rely on it.
- **Code graph:** Neo4j when it is up, else `.lightsout/graph.json`. Every edit is synced in the background. To set it up or fix it, follow the `lightsout-neo4j` skill. The password is in `.lightsout/secrets/`: never read or print it.
- **Grounding:** before each edit a hook adds the file's real map (what it defines, who uses it, its tests); after it, a check flags imports and calls of things that don't exist. Fix every flag; the done gate fails while one is open.
- **Dashboard:** `node .lightsout/bin/lightsout.mjs dashboard` (from the repo root) shows the map, hot spots, tests, the run and lessons, live.
- **Done gate:** when you finish, a hook runs the checks in `.lightsout/config.json`. If one fails you keep working. Strike 2: ask `lightsout-architect`. Strike 3: ask `lightsout-oracle`.
- **Models:** plan with `lightsout-architect` (Opus), build with `lightsout-builder` (Sonnet), search and run tests with `lightsout-scout` (Haiku), hardest calls with `lightsout-oracle` (Fable).
- **Tickets:** a pasted ticket's acceptance criteria are the agreed design. Do not stop to ask for sign-off; decide, write the decision down, and keep going.
- **Lessons:** when something broke and got fixed, write a candidate to `.lightsout/lessons/inbox/` and have `lightsout-lesson-reviewer` verify it.
- **Never:** read or print secrets, skip or delete tests to get green, force-push shared branches, or edit `.lightsout/config.json` and `.claude/settings.json` during a run.
<!-- lightsout:end -->
