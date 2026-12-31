# Changelog

## 0.4.0 (unreleased)

- **`build`: one paragraph to a running app.** `build "<what to build>"` works in any folder (it makes the folder a git repo and picks a stack when it's empty). Claude writes a spec and a feature list, a separate tester writes the checks, then one fresh session builds each feature. The harness itself starts the app, runs the checks and marks a feature done. A feature gets 3 tries, then it is blocked with the reason. Milestone reviews look at the whole app. At the end the app is left running, with `.lightsout/build/REPORT.md`.
  - Options: `--dir`, `--resume`, `--fresh`, `--stop`, `--no-start`, `--blueprint`, `--tries`, and caps. Per Claude session: 45 minutes and $10 (`--session-minutes`, `--session-usd`). Per `build` command: 480 minutes, $150 and 300 sessions (`--minutes`, `--usd`, `--sessions`).
  - Stopped by a cap, a crash or Ctrl-C? `build --resume` carries on. A new paragraph in a finished folder adds to the app.
  - `run` is now another name for `build`. `run --classic` (or `run --rounds n`) keeps the old single-session loop.
  - Builders can't change the checks, the feature list or the build state. The tester writes only checks; reviewers only read.
  - No big real app has been built with it yet. It is tested end to end with a fake Claude.
- **`build` picks a blueprint by itself.** When a new build's paragraph clearly fits one, it uses it and says so in one line. The choice is kept for `--resume`. `--blueprint none` starts from zero.
- **Three new blueprints:** `saas`, `marketplace` and `ops-dashboard`, next to `erp`.
- **Commands work without npm.** The package is not on npm yet, so `npx lightsout-harness` fails. Now:
  - `init` writes a launcher, `.lightsout/bin/lightsout.mjs` (plus `lightsout` and `lightsout.cmd`), that runs this computer's copy of the harness. It holds no local path, so it is safe to commit.
  - Every hint the harness prints, to you or to Claude, names a command that works there: the launcher, else the plugin's own copy, else `npx -y github:ichillous/lightsout-harness`.
  - The plugin's skills run the plugin's own copy.
- **Start `build` from inside Claude Code.** Child Claude sessions no longer inherit `CLAUDECODE` and the other variables of the session that started them, so Claude Code doesn't refuse to start.
- The launcher in `.lightsout/bin/` is locked during `build` and `run`, like the other factory files.
- `blueprint list` lines up its columns.
- A shorter README, with the long reference moved to `docs/reference.md`.

## 0.3.0 (unreleased)

- **Ready for Claude's plugin directory.** Passes `claude plugin validate . --profile directory --strict`.
  - Adds a listing icon (`.claude-plugin/icon.png`, 512 px), plus documentation, support and privacy links in `plugin.json`.
  - Declares every host the plugin reaches under `network.hosts`.
  - Adds `PRIVACY.md`.
- **The npx command moved from `bin/` to `cli/`.** The plugin directory won't install a plugin with a top-level `bin/` folder on claude.ai and in Cowork. `npx lightsout-harness` works the same.
- **The plugin install is now the first way in the README.** A new section says what the plugin runs and which hosts it connects to.
- `CLAUDE.md` for working on this repo moved to `.claude/CLAUDE.md`, because a `CLAUDE.md` at a plugin's root is never loaded.
- `.gitattributes` no longer rewrites line endings, because the directory refuses attributes that rewrite files. CI checks files out with LF endings instead.

## 0.2.0

- **Owner portal** at `/portal` in the reference ERP and in the `erp` blueprint (`references/portal.md`, tests `T-portal-1` to `T-portal-7`), so `run --blueprint erp` builds it too. Owner password set from the terminal (`npm run owner-password`, scrypt), rate-limited sign-in, HttpOnly SameSite=Strict session cookie (Secure over https), CSRF on every form, strict CSP. Sections: Connections (UPS, FedEx, email, accounting keys, AES-256-GCM at rest, last 4 only), Devices (printer test to the printer or to a file, scanner test), Network (address, LAN, MCP check), EDI partners (needs certification until confirmed), Import (CSV preview, mapping, dry run, apply without stopping the app; screenshots queued for Claude), Activity (audit log, read only). Same design tokens as the dashboard, WCAG AA, keyboard navigable, phone menu.
- MCP ops server: 11th tool `connection_status` (yes/no per hookup, never keys or settings), `GET /connections/status`.
- Shipping: with UPS keys saved, `ship_order` says a real carrier is configured. The UPS adapter is off unless live mode is on (`ERP_CARRIER_LIVE=1`), is never called in tests, and is marked not verified against the live UPS API.

- **Grounding for an AI-only workflow.** Before every Edit/Write, a new PreToolUse hook (`ground.mjs`) gives Claude the file's real map from the graph: what it defines, who uses which names, what it imports, its tests (Neo4j in 250 ms, else `graph.json` under 10 MB; never blocks). After every edit, a new PostToolUse check (`verify-edit.mjs`) flags imports of missing files or undeclared packages, named imports the target doesn't define, and calls of undefined names (JS/TS; Python imports). Flags go straight back to Claude, stay open until fixed, and fail the done gate and each `run` round as the "grounding check". `// lightsout-allow: <name>` marks a deliberate exception. Checker errors never block.
- `graph bench`: times grounding lookups on the current repo (Neo4j and `graph.json`) and the whole hook end to end. Numbers measured here, against a fake Neo4j and synthetic repos up to 100k files, are in `docs/neo4j.md`, with what is not measured yet. A planted-hallucination fixture: the checker catches 13 of 13 with 0 false flags; 0 false flags on this repo; 1 (real) flag in 621 files of installed npm packages.
- The `lightsout-neo4j` and `lightsout-factory` skills now say: query the graph before writing, and resolve every grounding flag before a round is done.

- **Code graph in Neo4j, read by Claude.** A zero-dependency client for Neo4j's HTTP Query API (`fetch`, no driver). The graph model (files, symbols, imports resolved to files, calls, tests and the files they cover, modules, commits, lessons) is synced with batched `UNWIND`/`MERGE`, uniqueness constraints and indexes, only for files whose signature changed, with a time cap per sync and resume. `graph up | down | status | sync | rebuild | queries`.
- **Neo4j installs by default**, the most reliable way per OS: Docker when it's running (`neo4j:2026-community`, one container and volume per repo, 127.0.0.1 only), else Homebrew, Neo4j's apt/yum repo, or Java 21 plus the server zip on Windows. A strong random password lives only in `.lightsout/secrets/neo4j.json` (gitignored, 0600, blocked for agents, never printed). If Neo4j can't run, everything keeps working on `graph.json`, and setup says so in one line. `planNeo4jInstall` is pure and tested for every OS.
- **Hooks use it.** The context hook pulls callers, blast radius, covering tests and hot spots from Neo4j within 0.8 s and falls back to `graph.json` on any error (and skips Neo4j for 30 s after a failure). The session hook names hot spots and the dashboard. A new PostToolUse hook queues every Edit/Write and a background worker syncs it, debounced, never blocking.
- **The graph scales**: `graph.json` updates are incremental (stat, then content hash), stop at a time budget with a resume cursor, and default to 200,000 files.
- **Live dashboard**: `lightsout-harness dashboard` serves a read-only page on 127.0.0.1 (no dependencies, no CDN): architecture map (clustered by folder, zoomable, keyboard navigable), hot spots, test coverage map, build progress with caps, lessons and activity. It refreshes over server-sent events on every sync. Dark and light themes, WCAG AA contrast, a hamburger menu on phones. `run` starts it, writes live `progress.json`, syncs the graph at the end of each round and puts the dashboard address in `report.md`.
- **`lightsout-neo4j` skill**: Claude sets up Neo4j, the schema, the first sync and the dashboard end to end without asking. Saved queries for Neo4j Browser in `.claude/lightsout/neo4j/queries.cypher`.
- `doctor` reports Neo4j and the dashboard. Facts, sources and limits: `docs/neo4j.md`.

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
