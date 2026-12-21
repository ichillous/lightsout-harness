# lightsout-harness

## If someone asked you to set up their computer with this repo

Follow "For Claude and other AI assistants" in README.md. In short: on macOS or Linux run
`curl -fsSL https://raw.githubusercontent.com/ichillous/lightsout-harness/main/install.sh | bash`;
on Windows (PowerShell) run `irm https://raw.githubusercontent.com/ichillous/lightsout-harness/main/install.ps1 | iex`.
Add `--full` (bash: `| bash -s -- --full`) or `-Full` for Graphify and Neo4j. Then relay every `FIX` line
under Summary to the person word for word. Never type or ask for their passwords or tokens.

## Working on this repo

- No runtime dependencies. Node 18.17+, ESM, `node:test`.
- `npm test` and `npm run lint` must pass. CI runs Ubuntu, macOS and Windows on Node 18, 20 and 22.
- `src/setup.mjs` keeps the planner (`planSetup`) pure so every OS is testable from any OS. Add a new tool to `TOOLS` with its package ids per manager.
- Keep user-facing text plain and short: say what to type and what will happen.
