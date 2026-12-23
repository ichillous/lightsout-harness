# Changelog

## 0.2.0 (unreleased)

- `demo machine-shop`: a 20-person machine shop in one paragraph (`examples/machine-shop/plant.md`), the config the blueprint's guide makes of it, and a reference ERP (`examples/machine-shop/app/`, zero dependencies): REST API for all 9 blueprint modules, server-side rules, an audit entry on every write, a JSON-file store with atomic writes, idempotency keys, ZPL and PDF labels with Code 128 and GS1-128, lot genealogy for recalls, and a small dashboard with a phone menu. The command copies it to a new folder, starts the app and the MCP ops server (http adapter), and runs a scripted day over stdio MCP, then stops everything (Windows too). `--serve` keeps the dashboard open; `--build` instead hands the paragraph to `run --blueprint erp` in a new repo.
- Tests: every blueprint acceptance test (`T-core-1` to `T-bill-5`) runs against the reference app; the scripted day runs over real stdio MCP against the real app on a free port. `npm test` now also runs `examples/*/test/`.

- Blueprints: skill packs Claude reads before it builds. The first, `erp`, covers items and units, BOMs, purchasing, receiving, inventory with lots and serials, work orders and routing, sales, pick/pack/ship, labels (ZPL/PDF), invoices and the audit log, each with its state machine, rules and acceptance tests, plus a plain-words-to-config guide. `blueprint list`, `blueprint show <name>`, `run --blueprint <name>` and the `blueprint` config key. `init` copies blueprints into `.claude/lightsout/blueprints/`.
- MCP ops-server template (`harness/templates/mcp-ops/`): a zero-dependency stdio MCP server (protocol 2025-06-18) with 10 ERP tools, JSON Schema checks at call time, a required `reason` on every write, audit entries, tool errors instead of crashes, and redaction of secrets. Adapters: HTTP (the app's REST API) and in-memory (tests, demos). A run with a blueprint copies it to `ops/mcp/` and adds an `mcp-smoke` check; `init` registers it in `.mcp.json` when present (merged, backed up, undone by `restore`).

- `run --engine sdk|cli` and the `engine` config key. The new `sdk` engine drives Claude through the Claude Agent SDK (`@anthropic-ai/claude-agent-sdk`, an optional peer dependency loaded only when present): same model split, caps, checks, hooks, secret-deny rules, env scrubbing, tamper restore, skip detection, branch, report and exit codes. The harness subagents are registered in code and the guard also runs as an in-process hook. Default: `sdk` when installed, else `cli`.
- `doctor` shows whether the Agent SDK is installed.
- One-line installers for a fresh computer: `install.sh` (macOS, Linux) and `install.ps1` (Windows). They get Node.js and Git first, so `npx` works, then hand over to `setup`.
- `setup`: installs what's missing with the right commands for the machine (Homebrew, winget, apt, dnf, pacman, zypper, apk, or the official installers), saves the tool folders to PATH, walks through the Claude Code and GitHub sign-ins, then runs `init` in the repo you're in. Skips what's already there.
- `setup --full`: adds uv, Graphify (with its Claude Code skill) and Neo4j.
- `doctor` shows the optional extras and points to `setup` for anything missing.
- README "Start here" for non-technical people, and steps for Claude when someone pastes the repo link.

## 0.1.0 (unreleased)

- `init`: 4D context hook, session hook with a code graph, guard hook, done gate, six model-split subagents, three skills, lessons memory, backups and `restore`.
- `run`: the no-human factory loop. Plans with Opus, builds with Sonnet, runs the checks itself, ships on green. Stops on green or on a time, money or round cap.
- Anti-cheat: protected rules are restored, skipped tests fail the round, no checks means no green.
- Claude Code plugin and marketplace manifest.
- CI on Ubuntu, macOS and Windows with Node 18, 20 and 22.
