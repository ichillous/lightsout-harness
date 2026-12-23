# lightsout-harness

## If someone asked you to set up their computer with this repo

Follow "For Claude and other AI assistants" in README.md. In short: on macOS or Linux run
`curl -fsSL https://raw.githubusercontent.com/ichillous/lightsout-harness/main/install.sh | bash`;
on Windows (PowerShell) run `irm https://raw.githubusercontent.com/ichillous/lightsout-harness/main/install.ps1 | iex`.
Neo4j (the code graph) is part of the default setup. Add `--full` (bash: `| bash -s -- --full`) or `-Full` for Graphify too. Then relay every `FIX` line
under Summary to the person word for word. Never type or ask for their passwords or tokens.

## Working on this repo

- No runtime dependencies. Node 18.17+, ESM, `node:test`.
- `npm test` and `npm run lint` must pass. CI runs Ubuntu, macOS and Windows on Node 18, 20 and 22.
- `src/setup.mjs` keeps the planner (`planSetup`) pure so every OS is testable from any OS. Add a new tool to `TOOLS` with its package ids per manager.
- Keep user-facing text plain and short: say what to type and what will happen.
- Never print, log or commit a password. The Neo4j password lives only in `.lightsout/secrets/neo4j.json`; tests use the fake Query API in `test/fixtures/fake-neo4j.mjs`.
- Hooks that touch Neo4j fail open within a time budget and fall back to `.lightsout/graph.json`.
