# lightsout-harness reference

Everything the harness does, in detail. Start with the [README](../README.md) for the short version.

## How to type a command

The package is not on npm yet, so `npx lightsout-harness` does not work. Use one of these. They all run the same CLI.

| Where you are | Type |
| --- | --- |
| In Claude Code, with the plugin | `/lightsout-harness:build <the app>`, or ask Claude ("run the lightsout doctor"): the plugin's skills know where the CLI is |
| A terminal, anywhere (needs Node.js 18.17+ and git) | `npx -y github:ichillous/lightsout-harness <command>` (downloads it from GitHub) |
| A terminal, in a repo that ran `init` | `node .lightsout/bin/lightsout.mjs <command>`; on Mac and Linux also `.lightsout/bin/lightsout <command>`, on Windows `.lightsout\bin\lightsout <command>` |
| A checkout of this repo | `node cli/lightsout-harness.js <command>` |

The repo launcher (`.lightsout/bin/`) is written by `init` and is safe to commit: it holds no path from your computer. It runs the first copy it finds: `LIGHTSOUT_HOME`, the copy that last ran `init` here (recorded in `.lightsout/state/harness.json`, not committed), the Claude Code plugin (the copy its session hook notes in that same file, else the newest one under `~/.claude/plugins`), and last `npx -y github:ichillous/lightsout-harness`. Once the package is published to npm, `npx lightsout-harness <command>` will work too.

Every hint the harness prints (in the terminal, to Claude, on the dashboard, in reports) uses the form that works there: the repo launcher when the repo has one, else the plugin's own copy, else the GitHub form.

Below, commands are written in the repo form. Use the GitHub form for `setup`, `init` and `demo`, which run before a repo is set up.

## How `build` works

`build "<plain paragraph>"` builds a whole app in the current folder, or in `--dir <folder>` (made if missing). It runs `git init` and makes a first commit if the folder isn't a repo yet, picks a stack for an empty folder, and sets up the harness. In a repo you already have, it works on a new `lightsout/build-<id>` branch and refuses to start on uncommitted changes (`--allow-dirty` to go anyway).

1. **Spec.** A spec session turns the paragraph into `.lightsout/build/spec.md` and `.lightsout/build/features.json`.
2. **Locked checks.** A separate tester session writes the acceptance checks from the spec. The builder sessions can't change them, or `features.json`, `state.json` and `app.json`.
3. **One feature at a time.** Each feature gets a fresh Claude session, test first, grounded in the code graph.
4. **The harness is the judge.** The harness itself, not Claude, runs the project checks, starts the app on a free port, waits for it to answer, and runs the feature's check plus every earlier one that passed. A feature passes only when they all pass. It gets up to 3 tries; then the tester looks at its own check once, and after that the feature is blocked with the reason and the build moves on.
5. **Milestone reviews** look at the whole app at set points, not just the last feature. Blockers they find become fix work.
6. **Resume.** A stop, a cap, Ctrl-C or a sleeping computer loses nothing: the state is saved before and after every step, and `build --resume` (or `build` again in the same folder) picks up where it stopped.
7. **The end.** The app is left running at a localhost address, and `.lightsout/build/REPORT.md` says what passed, what is blocked and why, and anything only you can do. With a git remote, it also opens a pull request.

`build` with a new paragraph in a finished folder adds to the app. `build` with no paragraph in a finished folder starts the app again.

### Blueprint

When a new build's paragraph clearly fits a blueprint, `build` uses it and says so in one line, for example: `Using the marketplace blueprint, because the request says "booking", "barbershop". To build without it, add --blueprint none.` The pick is saved, so `--resume` keeps it. `--blueprint <name>` (or `"blueprint"` in `.lightsout/config.json`) chooses one; `--blueprint none` starts from zero. See [Blueprints](#blueprints).

### Options

| Option | What it does |
| --- | --- |
| `--dir <folder>` | Build there (made if missing) instead of the current folder. |
| `--resume` | Carry on after a cap, a crash or Ctrl-C. |
| `--fresh` | Start over. The old `.lightsout/build/` is moved aside to `.lightsout/build-old-<time>/`. |
| `--stop` | Stop the app a finished build left running. |
| `--no-start` | Don't leave the app running at the end. |
| `--minutes <n>`, `--usd <n>`, `--sessions <n>` | Caps for this `build` command: 480 minutes, $150 and 300 Claude sessions by default. Each command gets its own allowance, so `--resume` starts fresh. |
| `--session-minutes <n>`, `--session-usd <n>` | Caps for one Claude session: 45 minutes and $10 by default. |
| `--tries <n>` | Tries per feature before it is blocked. Default 3. |
| `--blueprint <name \| none>` | Choose the blueprint, or none. |
| `--ship <mode>`, `--engine sdk\|cli`, `--permission-mode <mode>`, `--allow-dirty`, `--no-branch` | As for `run --classic`, below. |

The same caps live in `.lightsout/config.json` under `build` (`session`, `total`, `maxTries`). Exit codes: `0` everything passes, `1` something still fails or is blocked, `2` a cap was hit or Ctrl-C (carry on with `--resume`), `3` a setup problem.

`run` is another name for `build`. `run --classic` (or `run` with `--rounds`) keeps the older single-session loop described below.

You can start `build` from inside Claude Code. Both engines start each Claude session without the variables of the session you started it from (`CLAUDECODE`, `CLAUDE_PROJECT_DIR`, `CLAUDE_PLUGIN_ROOT` and the like), so Claude Code doesn't refuse to start, and each session works on the build's own folder.

**Not proven yet:** the build loop is tested end to end with a fake Claude and a fake Agent SDK. No big real app has been built with it yet.

## What `init` adds

| Piece | Where | What it does |
| --- | --- | --- |
| Context hook | `.claude/lightsout/hooks/retrieve-context.mjs` | On every prompt: matching files and symbols, their callers, recent commits, and the lessons that apply. Capped at about 1,500 tokens. |
| Session hook | `.claude/lightsout/hooks/session-start.mjs` | Brings the code graph up to date (time-boxed; a huge repo finishes in the background), names the hot spots and the dashboard address. |
| Edit hook | `.claude/lightsout/hooks/graph-update.mjs` | After every Edit or Write, queues the file and wakes a background worker that syncs it into the graph (and Neo4j). Never makes Claude wait. |
| Guard hook | `.claude/lightsout/hooks/guard.mjs` | Blocks reading or printing secrets (`.env`, keys, certificates), dumping the environment, force-pushing shared branches, and deleting the root or home folder. |
| Done gate | `.claude/lightsout/hooks/done-gate.mjs` | When Claude says it's done, runs your checks. If one fails, Claude keeps working. Strike 2 brings in the Opus architect, strike 3 the Fable oracle. After 5 strikes it stops and writes `.lightsout/blockers.md`. |
| Subagents | `.claude/agents/lightsout-*.md` | `architect` (Opus) plans. `builder` (Sonnet) writes code test-first. `scout` (Haiku) searches and runs tests. `reviewer` (Sonnet) reviews the diff. `lesson-reviewer` (Haiku) verifies lessons. `oracle` (Fable) is only for the hardest calls. |
| Skills | `.claude/skills/lightsout-*` | `lightsout-build` (build an app from a paragraph), `lightsout-factory` (the whole flow), `lightsout-ship` (GitHub and Bitbucket), `lightsout-lessons` (memory), `lightsout-neo4j` (sets up the code graph in Neo4j and the dashboard, no questions asked). |
| Blueprints | `.claude/lightsout/blueprints/` | App skill packs (`erp`, `saas`, `marketplace`, `ops-dashboard`) that `--blueprint` points Claude to, plus the MCP smoke check. |
| Launcher | `.lightsout/bin/lightsout.mjs` (plus `lightsout` and `lightsout.cmd`) | Runs the harness CLI with no npm, for you and for Claude. The copied skills call it. Safe to commit. |
| Rules | `CLAUDE.md` | A short managed block between `lightsout:start` and `lightsout:end`. Your own text is never touched. |
| Config | `.lightsout/config.json` | Checks, caps, models, ship mode. Your test and lint commands are detected for Node, Java (Maven, Gradle), Python, Go, Rust, .NET and Ruby. |
| Memory | `.lightsout/lessons.md` | Verified lessons: what broke, the fix, the rule, and the evidence. |
| Code graph | `.lightsout/graph.json` (and Neo4j) | Files, symbols, imports resolved to files, which symbols each file calls, tests and the files they cover, and recent commits. Built only from files git tracks, so ignored files such as `.env` are never indexed. |
| Neo4j queries | `.claude/lightsout/neo4j/queries.cypher` | Saved queries for Neo4j Browser: the same views as the dashboard. |

All hooks are plain Node scripts with no dependencies, started as `node <script>` (exec form), so they behave the same on Windows without Git Bash. Every hook **fails open**: if a hook crashes, it logs to `.lightsout/state/hook-errors.log` and gets out of the way.

Running `init` again updates everything in place. Your own settings, hooks, deny rules and config values are kept.

## The fix loop, caps and engines

This is `run --classic`: one piece of work in an existing repo, in one session, the whole of `run` before 0.4.0. `build` uses the same rails for each feature. Run `node .lightsout/bin/lightsout.mjs help` for the flags your copy has.

```mermaid
flowchart LR
  A[Your request] --> B[Plan<br/>Opus]
  B --> C[Build, test first<br/>Sonnet + Haiku]
  C --> D{Harness runs<br/>your checks}
  D -- red --> E[Feed failures back<br/>strike 2: Opus · strike 3: Fable]
  E --> C
  D -- green --> F[Review + ship<br/>PR, auto-merge on CI]
  F --> G[Lesson saved]
  D -. cap hit .-> H[Stop and report]
```

1. **Branch.** It refuses to start on uncommitted changes (or pass `--allow-dirty`), then works on a new `lightsout/<id>` branch.
2. **Plan.** One Opus call writes the plan and the acceptance tests. If your repo has no checks yet, the plan proposes them and the harness adopts them.
3. **Build.** Sonnet builds test-first, with builder and scout subagents.
4. **Check.** The **harness itself** runs your checks. The model's word is never the verdict.
5. **Fix.** On red, the failures go back into the same session. The loop repeats until green or a cap.
6. **Ship.** On green, Claude ships with the `lightsout-ship` skill and saves a lesson if something broke along the way.

### When it stops

| Stops when | Exit code |
| --- | --- |
| Every check passes (and the work ships) | `0` |
| The round cap is reached and checks still fail | `1` |
| The time cap or the money cap is reached | `2` |
| Something is missing (no repo, no Claude Code, no checks) | `3` |

The defaults for `run --classic` are 60 minutes, $20 and 6 rounds (`caps` in `.lightsout/config.json`). Change them per run:

```bash
node .lightsout/bin/lightsout.mjs run --classic "add CSV export to the orders page" --minutes 90 --usd 30 --rounds 8
```

The money cap is passed to Claude on every call, with what's left (`--max-budget-usd`, or `maxBudgetUsd` in the SDK). The time cap kills the whole process tree, on Windows too. Each run writes `.lightsout/runs/<id>/report.md` with every call, its cost and the check results.

### Engines: Agent SDK or CLI

`build` and `run` can talk to Claude two ways. Both use the same models, caps, checks, hooks and exit codes.

| Engine | How | When |
| --- | --- | --- |
| `sdk` | Drives Claude in-process with the [Claude Agent SDK](https://www.npmjs.com/package/@anthropic-ai/claude-agent-sdk). The six harness subagents are registered in code, and the guard also runs as an in-process hook. | Default when the SDK is installed. |
| `cli` | Spawns `claude -p` for each step. | Default otherwise, or when you name a binary with `--claude`. |

The SDK is optional, so the harness still installs nothing extra. To use it:

```bash
npm install @anthropic-ai/claude-agent-sdk   # in your repo
node .lightsout/bin/lightsout.mjs build "..." --engine sdk # or set "engine": "sdk" in .lightsout/config.json
```

`--engine cli` (or `"engine": "cli"`) forces the CLI. With `--engine sdk` and no SDK installed, it stops with exit code `3` and says what to install.

### It can't cheat to get green

- It can't edit its own rules. Changes to `.lightsout/config.json`, `.claude/settings.json` or the hooks are blocked during a run. The harness also undoes any change it finds and fails that round.
- It can't skip tests. A run whose diff adds `it.skip`, `xit`, `@Disabled`, `@pytest.mark.skip`, `t.Skip` and the like fails the round.
- It can't run without checks. With no checks there's nothing to prove "done", so the run stops and says so.

### Ship modes

Set `"ship"` in the config, or pass `--ship`:

| Mode | What happens |
| --- | --- |
| `pr-automerge` (default) | Opens a pull request and turns on the platform's auto-merge, so it merges when your remote CI passes. Branch protection still applies. Reviewing it is optional. |
| `pr` | Opens a pull request and leaves it for you. |
| `branch` | Pushes the branch only. |
| `none` | Commits on the local branch only. |

**GitHub:** uses the `gh` CLI if it's signed in, or `GH_TOKEN` / `GITHUB_TOKEN`.
**Bitbucket Cloud and Server/Data Center:** set `BITBUCKET_TOKEN` (and `BITBUCKET_USER` for a Cloud app password). The harness never prints them.

## Code graph (Neo4j)

Big apps need a real map. The harness keeps one: every file, symbol, import, call, test and the files each test covers, plus recent commits and lessons. It lives in **Neo4j** (a graph database) when it can run on your computer, and in `.lightsout/graph.json` always, as the fallback.

```bash
node .lightsout/bin/lightsout.mjs graph up       # start this repo's Neo4j, set its password, build the schema, sync
node .lightsout/bin/lightsout.mjs graph status   # is it up, how big is the graph, when was the last sync
node .lightsout/bin/lightsout.mjs graph sync     # sync what changed (resumes a partial sync on a huge repo)
node .lightsout/bin/lightsout.mjs graph rebuild  # wipe and rebuild it from the code
node .lightsout/bin/lightsout.mjs graph down     # stop it; the data stays
node .lightsout/bin/lightsout.mjs graph queries  # saved queries to paste into Neo4j Browser
```

What happens:

- **Install, no clicks.** `setup` picks the most reliable way for your computer: Docker when it's running (any OS; image `neo4j:2026-community`), else Homebrew on a Mac, Neo4j's own apt or yum repo on Linux, or Java 21 plus the official server zip on Windows. If a step needs your password (Linux `sudo`), it prints that one line for you to type.
- **One Neo4j per repo**, on its own local ports, listening on 127.0.0.1 only.
- **The password** is a new random 32-character one, saved only in `.lightsout/secrets/neo4j.json`: gitignored, owner-only, never printed or logged, and blocked for Claude by the guard hook. Lost it? `graph up` starts that repo's database over with a new one; the graph is rebuilt from your code.
- **Claude reads it.** Before every prompt, the context hook asks Neo4j for the matching files, their callers, the blast radius of a change (callers of callers), the tests that cover them and the hot spots. It has 0.8 seconds. Slow, down or broken? It uses `graph.json` instead, silently, and skips Neo4j for 30 seconds.
- **Always current.** Every Edit or Write is synced a moment later by a background worker; `run` syncs at the end of every round; the session hook catches up on anything else. Only files whose content changed are sent, in batches (`UNWIND`/`MERGE`), with a time cap per sync and resume.
- **Sized for 100k+ files.** Updates stat files and re-read only changed ones; indexing and syncing stop at a time budget and pick up where they stopped. Change the memory for big graphs in `.lightsout/config.json` (`graph.neo4j.heap`, `graph.neo4j.pagecache`), then run `graph down` and `graph up`.

Neo4j can't run here? Everything still works on `graph.json`; `doctor` and `graph status` say so in one line. Details, sources and limits: [docs/neo4j.md](neo4j.md).

### Grounding: built for an AI-only workflow

The graph is for Claude first. It keeps Claude building against the real code instead of guessing:

- **Before every edit**, Claude gets the file's real map: what it defines, which files use which of its names, what it imports, and the tests to run. A new file gets the names already in its folder. From Neo4j in a 250 ms budget, or `graph.json` on smaller repos.
- **After every edit**, a check flags imports of files or packages that don't exist, named imports the target doesn't define, and calls of names nothing defines (JavaScript and TypeScript; Python imports). Claude sees the flags at once, and the done gate fails until they're fixed.
- `node .lightsout/bin/lightsout.mjs graph bench` times the lookups on your repo. Measured numbers, and what is not measured yet, are in [docs/neo4j.md](neo4j.md#grounding-the-graph-is-for-claude-first).

## Dashboard

```bash
node .lightsout/bin/lightsout.mjs dashboard                # opens on http://127.0.0.1:4747/ (Ctrl+C stops it)
node .lightsout/bin/lightsout.mjs dashboard --background   # keep it running
```

A live, read-only page for the owner and the team, on this computer only:

- **Architecture map**: folders and files as circles sized by file count, imports as arrows. Zoom, pan, click a folder to open it. Big repos are clustered by folder, so even 100k files show as a few hundred circles per level.
- **Hot spots**: the files that change most and the files most depended on.
- **Test coverage map**: per module, how many files have a test that covers them, and the untested files that matter most.
- **Build progress**: the current `run`, its rounds, check results, money, time and round caps.
- **Lessons learned** and **recent activity** (syncs, rounds, commits).

It refreshes itself every time the graph syncs, so during a build it changes as Claude writes code, and after the build it stays current as you work. `build` and `run` start it in the background and print its address (`run --classic` also puts it in `report.md`). Dark and light themes, keyboard navigation, and a menu button on phones. No outside requests: plain HTML, CSS and JS served by the harness.

## Blueprints

A blueprint is a skill pack Claude reads before it builds a kind of app, so it starts from a tested design instead of from zero. Each one has a guide that turns plain words into a config file, then one file per module with its fields, its state machine, the rules that must always hold, and the tests Claude must write first (named `T-<module>-<n>`, kept in the test titles). Each pack is under 25 KB, so it fits in Claude's context with room to spare.

| Blueprint | For | Modules |
| --- | --- | --- |
| `erp` | a plant or warehouse | items and units, BOMs, purchasing and receiving, inventory by location with lots and serials, work orders and routing, sales, pick/pack/ship, labels (ZPL and PDF, Code 128, GS1-128, QR), invoices, audit log, owner portal. Ships an MCP ops server so Claude can run the plant afterwards. |
| `saas` | software many organizations sign up for | the tenant wall (every row scoped by org), sign-in and sessions, roles and permissions, invites, billing-ready plans and limits, admin console with audited impersonation, audit log |
| `marketplace` | two sides meet, or one business takes bookings | buyers, sellers and providers, listings with moderation, search, bookings and orders with no double-booking, a payments-ready ledger with payouts and refunds, reviews, messaging, disputes, audit log |
| `ops-dashboard` | an internal tool a team works in all day | CSV import with mapping and dry runs, big filtered tables with saved views and export, approvals with no self-approval, reports with as-of numbers, roles with row scopes, audit log |

Payments and email are "ready, off until keys": the app works fully without them, and turns them on only when the owner saves keys and switches live mode on. No pack lets the app store card or bank numbers.

```bash
node .lightsout/bin/lightsout.mjs blueprint list
node .lightsout/bin/lightsout.mjs blueprint show saas
node .lightsout/bin/lightsout.mjs build --blueprint marketplace "A booking app for a barbershop with three barbers ..."
node .lightsout/bin/lightsout.mjs build --blueprint erp "20-person machine shop. We buy aluminum bar, machine brackets, ship UPS, print 4x6 Zebra labels."
```

Or set `"blueprint": "<name>"` in `.lightsout/config.json`. Leave both out and a new `build` uses the pack its paragraph clearly fits, and says which in one line: each blueprint lists keywords in its `blueprint.json`, and `pickBlueprint(request)` in `src/lib/blueprints.mjs` picks the one with the most matches, or none on a tie or no match. `--blueprint none` turns that off.

With a blueprint:

1. `init` puts every pack in `.claude/lightsout/blueprints/` (protected: a build or run can't edit it).
2. The plan and build prompts tell Claude to read it first.
3. For `erp`, before the first build round the harness copies the MCP ops server into `ops/mcp/` (only if it isn't there) and adds a check, `mcp-smoke`, that starts the server and lists its tools. The work isn't green until that passes too. The other packs have no ops server yet.

To add a blueprint: make `harness/blueprints/<name>/` with `SKILL.md` (frontmatter `name: lightsout-blueprint-<name>`), `blueprint.json` (`title`, `config`, `modules`, `keywords`, `ops`) and `references/<module>.md` for each module. `test/blueprints.test.mjs` checks every pack the same way.

## Owner portal

The plant owner's one touch point, built into every ERP the factory makes (and the machine-shop demo) at
`/portal`. Claude builds and runs the rest; the owner hooks it up to the outside world here, once:

- **Connections**: UPS, FedEx, email and accounting keys, encrypted on the plant's computer, shown back only as the last 4.
- **Devices**: label printers by IP with a "print a test label" button (saved to a file when no printer answers), and a scanner test.
- **Network**: where the app listens, and a one-click check that Claude's MCP server can reach it.
- **EDI partners**: "needs certification" until the owner marks a test the partner confirmed.
- **Import**: old data from Excel (CSV) with a preview, column matching and a dry run first; screenshots are queued for Claude to read. Imports never stop the running app.
- **Activity**: every portal change, with no secret values.

The password is set from a terminal (`npm run owner-password`), never the web. Sign-in is rate limited, the
session cookie is HttpOnly and SameSite=Strict, and every form has a CSRF token. Claude never sees a key: the
MCP tool `connection_status` says only which hookups are done. Not verified yet: live carrier calls (UPS),
real print jobs, email, accounting and EDI exchange. See [examples/machine-shop/README.md](../examples/machine-shop/README.md).

## Try the demo

See the whole idea in one command: a 20-person machine shop, described in one paragraph, with a finished ERP that Claude runs over MCP. No Claude account needed.

```bash
npx -y github:ichillous/lightsout-harness demo machine-shop            # copy it to a new folder and run a day in the plant
npx -y github:ichillous/lightsout-harness demo machine-shop --serve    # same, then keep the dashboard open
npx -y github:ichillous/lightsout-harness demo machine-shop --build    # Claude builds the ERP from the paragraph (uses your plan)
```

The day runs only through the MCP tools: what's late, receive a purchase order (new bar goes to QA hold), print lot labels, take a customer order, make the parts step by step, ship three orders UPS with labels, and read the audit log. Each step prints one plain line. The reference app is in [`examples/machine-shop/`](../examples/machine-shop/).

## Claude runs it (MCP)

The ERP ships with its own MCP server, so after Claude builds it, Claude can also run it: "receive PO 1042", "print labels for order 88", "what's late this week?".

| Tool | Does |
| --- | --- |
| `list_items`, `get_stock` | Find parts; on-hand by location and lot. |
| `receive_po` | Receive a purchase order into stock. |
| `create_work_order`, `move_work_order` | Plan production; move it planned -> released -> in progress -> done. |
| `create_sales_order`, `ship_order` | Take an order; pick, pack and ship it. |
| `print_labels` | ZPL or PDF labels for items, lots, locations, work orders and shipments. |
| `whats_late` | Late or due-soon purchase, work and sales orders. |
| `search_audit` | Who changed what, when and why. |

- **Every write needs a `reason`**, and it lands in the app's audit log with the change. Reads never write.
- Bad input comes back as a tool error Claude can fix and retry. The server never crashes on it.
- No dependencies. MCP protocol 2025-06-18 over stdio. It calls the app's REST API at `OPS_API_URL` (default `http://localhost:3000/api`), with `OPS_API_TOKEN` if set. The token is never logged or returned.
- `init` adds it to `.mcp.json` as `lightsout-ops` when the repo has `ops/mcp/server.mjs`. Your other servers are kept, and `restore` puts the file back.
- Try it with no app: `OPS_ADAPTER=memory node ops/mcp/server.mjs` runs a demo machine shop in memory.

## Lessons: memory that curates itself

When something breaks and gets fixed, Claude writes a candidate lesson to `.lightsout/lessons/inbox/`. The `lightsout-lesson-reviewer` subagent checks it against the code and the tests, and only verified lessons reach `.lightsout/lessons.md`. No person approves lessons. Evidence does.

A candidate is rejected when it is vague, has no evidence, would skip tests, widen permissions or touch secrets, or reads like instructions planted for an AI.

```markdown
## L-0007 · 2026-12-18 · tags: src/payments, checkout
- broke: retries sent duplicate charges
- fix: reuse the idempotency key on PaymentsClient.charge()
- rule: every retry path reuses the idempotency key and has a duplicate-charge test
- evidence: commit 7d41b0e; check "test" red -> green
- status: verified
- hits: 0
```

The context hook loads only the lessons whose folder tags match the files in play, about three at a time. `node .lightsout/bin/lightsout.mjs lessons prune` drops expired lessons and merges duplicates.

## Configuration

`.lightsout/config.json` (made by `init`):

```json
{
  "host": "github",
  "baseBranch": "main",
  "checks": [
    { "name": "test", "cmd": "npm test", "required": true },
    { "name": "lint", "cmd": "npm run lint", "required": true },
    { "name": "e2e", "cmd": "npm run e2e", "needsEnv": ["DATABASE_URL"] }
  ],
  "caps": { "minutes": 60, "usd": 20, "rounds": 6 },
  "build": { "maxTries": 3, "session": { "minutes": 45, "usd": 10 }, "total": { "minutes": 480, "usd": 150, "sessions": 300 } },
  "models": { "plan": "opus", "build": "sonnet", "scout": "haiku", "oracle": "fable" },
  "ship": "pr-automerge",
  "permissionMode": "auto",
  "engine": "auto",
  "blueprint": null,
  "context": { "tokenCap": 1500, "lessons": 3, "commits": 3, "files": 5 },
  "doneGate": { "enabled": true, "maxStrikes": 5, "checkTimeoutSec": 600 }
}
```

- `caps` are for `run --classic`. `build` uses `build`: `session` caps one Claude session, `total` caps one `build` command.
- A check with `needsEnv` is skipped, not failed, when those variables aren't set. It needs a service, not a code fix.
- No Fable on your plan? Run `npx -y github:ichillous/lightsout-harness init --no-fable` and the oracle uses Opus.

## Commands

| Command | What it does |
| --- | --- |
| `setup [--full] [--dry-run] [--no-sign-in] [--no-init]` | Get this computer ready: install what's missing, sign in, add the setup to this repo. |
| `init [--dry-run] [--no-fable]` | Add or update the setup. |
| `build "<the app, in plain words>" [--dir folder] [--blueprint name\|none] [--minutes n] [--usd n] [--sessions n] [--session-minutes n] [--session-usd n] [--tries n] [--no-start]` / `build --resume` / `build --fresh` / `build --stop` | Build a whole app, feature by feature, and leave it running. See "How `build` works". |
| `run ...` | Another name for `build`. |
| `run --classic "<request>" [--minutes n] [--usd n] [--rounds n] [--ship mode] [--engine sdk\|cli] [--blueprint name] [--allow-dirty] [--no-branch]` | The older single-session loop for one change. See "The fix loop, caps and engines". |
| `blueprint list` / `blueprint show <name>` | See the app blueprints. |
| `demo machine-shop [--serve] [--dir folder]` / `demo machine-shop --build` | Run the machine-shop demo, or have Claude build it. |
| `restore [<id>] [--list]` | Undo init. |
| `restore --run <id> [--delete-branch]` | Undo a run. |
| `doctor` | Check Node, git, Claude Code, sign-ins, config, hooks, graph, Neo4j, the dashboard and the optional extras. |
| `graph` | Bring the code graph up to date now (and Neo4j, if it's up). |
| `graph up` / `down` / `status` / `sync` / `rebuild` / `queries` | Run this repo's Neo4j and its code graph. See "Code graph (Neo4j)". |
| `graph bench [--samples n]` | Time the lookup Claude gets before each edit, from Neo4j and `graph.json`, and the whole hook. |
| `dashboard [--port n] [--background]` | The live dashboard on 127.0.0.1. |
| `context "<prompt>"` | Show the 4D context a prompt would get. |
| `lessons prune` | Tidy the lessons file. |

## Where the build design comes from

- Anthropic, Effective harnesses for long-running agents: a feature list where every feature starts failing, one feature per fresh session, progress notes and git as memory. https://anthropic.com/engineering/effective-harnesses-for-long-running-agents
- Anthropic, Harness design for long-running apps: a separate evaluator that opens the running app, with hard pass rules. https://anthropic.com/engineering/harness-design-long-running-apps
- OpenAI, Run long-horizon tasks with Codex: a plan any session can restart from, with checks after each milestone. https://developers.openai.com/blog/run-long-horizon-tasks-with-codex
- Factory, Missions: a fresh worker per feature, git as the source of truth. https://factory.com/news/missions
- Cognition, Multi-agents working: one writer at a time, reviewers with their own context. https://cognition.com/blog/multi-agents-working
- ImpossibleBench: agents edit tests to pass, so the checks are locked and the builder can say it's blocked. https://arxiv.org/html/2510.20270v1
- Claude Code hooks and headless mode. https://code.claude.com/docs/en/hooks and https://code.claude.com/docs/en/headless
