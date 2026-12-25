# lightsout-harness

**A lights-out software factory for Claude Code.** One command sets up your computer and your repo. One more builds what you ask for, with no person in the loop.

## Install it in Claude Code (fastest)

Already have Claude Code? Type these two lines inside it:

```
/plugin marketplace add ichillous/lightsout-harness
/plugin install lightsout-harness@lightsout
```

That's it. The hooks, subagents and skills now work in every repo you open. Nothing else to install.

Want the setup committed to one repo, so your whole team gets it? Also run `npx lightsout-harness init` in that repo. If both are installed, the plugin's hooks step aside in repos that have the `init` setup, so nothing runs twice.

## New computer? Set everything up (no tech skills needed)

Use this when the computer doesn't have Claude Code, Node.js or Git yet.

**1. Copy one line, paste it, press Enter.**

On a **Mac**: open the **Terminal** app (press Cmd + Space, type `Terminal`, press Enter) and paste:

```bash
curl -fsSL https://raw.githubusercontent.com/ichillous/lightsout-harness/main/install.sh | bash
```

On **Windows**: open **PowerShell** (press the Windows key, type `PowerShell`, press Enter; not as Administrator) and paste:

```powershell
irm https://raw.githubusercontent.com/ichillous/lightsout-harness/main/install.ps1 | iex
```

On **Linux**: use the Mac line in a terminal.

**2. Follow what it says.** It installs only what's missing, and picks the right commands for your computer:

| Tool | What it's for | Mac | Windows | Linux |
| --- | --- | --- | --- | --- |
| Node.js | runs this tool | Homebrew, or the official download | winget | official download |
| Git | keeps every version of your code | Homebrew, or Apple's tools | winget | your package manager |
| Claude Code | the AI that writes the code | official installer | official installer | official installer |
| GitHub CLI | lets Claude open pull requests | Homebrew | winget | your package manager |
| Neo4j | holds the code graph for big codebases and feeds the dashboard | Docker if it's running, else Homebrew | Docker if it's running, else Java 21 + the official server zip | Docker if it's running, else Neo4j's apt or yum repo |

Then it signs you in. Your browser opens for **Claude** (you need a Pro, Max, Team or Enterprise plan) and for **GitHub**. It never sees or saves your passwords. Last, if you ran it inside a project folder, it adds the harness to that project and starts that project's code graph in Neo4j. If Neo4j can't run on your computer, it says so in one line and the harness keeps working without it.

**3. Want the extra too?** Graphify (turns your code and docs into a knowledge graph Claude can search):

```bash
curl -fsSL https://raw.githubusercontent.com/ichillous/lightsout-harness/main/install.sh | bash -s -- --full
```

```powershell
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/ichillous/lightsout-harness/main/install.ps1))) -Full
```

Already have Node? The same setup is one command: `npx lightsout-harness setup` (add `--full` for Graphify). Run it again any time: it skips what's already there and fixes what's missing. Check everything with `npx lightsout-harness doctor`.

**Things you may see, and what to do:**

- **Mac asks for your password.** That's Homebrew, the Mac's app installer. Type your Mac password and press Return. Nothing shows while you type; that's normal.
- **Mac opens a window to install "command line developer tools".** Click Install, wait, then paste the same line again.
- **Windows asks "Do you want to allow this app to make changes?"** Click Yes.
- **Windows says winget is missing.** Open the Microsoft Store, search for "App Installer", click Update, then paste the line again.
- **At the end it says "Open a new terminal window".** Close the window and open a new one, so it sees the new tools.

### If you use the Claude app

Paste this repo's link into Claude (the desktop app or Claude Code) and say "set up my computer with this". Claude reads the section below and runs the right line for your computer. When it gets to the sign-ins, it tells you exactly what to type, because sign-ins need you in the browser.

### For Claude and other AI assistants

When someone gives you this repo and asks you to set up their computer or install it:

1. Find the operating system. macOS or Linux: run `curl -fsSL https://raw.githubusercontent.com/ichillous/lightsout-harness/main/install.sh | bash`. Windows: run `irm https://raw.githubusercontent.com/ichillous/lightsout-harness/main/install.ps1 | iex` in PowerShell. Neo4j is part of the default setup. For Graphify too, add `-s -- --full` (bash) or use the `-Full` form above (PowerShell). Run it from their project folder if they have one, so the harness is added there too.
2. Before you run it, tell them in one line that it installs free tools (listed above), each under its own license.
3. Without a keyboard attached, the setup can't do the browser sign-ins itself. It prints them under **Summary** with `FIX` and an arrow. Tell the person each line exactly: usually `claude auth login` and `gh auth login --web`, typed in their own terminal.
4. On a Mac with no Homebrew, it installs Node.js in the home folder (no password needed). If Git is missing, a window from Apple opens: tell them to click Install, then run the line again.
5. Finish with `npx lightsout-harness doctor` and relay anything marked `FIX`.

Never type or ask for their passwords or tokens; every sign-in happens in their browser.

---

## Already set up? The two commands

```bash
npx lightsout-harness init
npx lightsout-harness run "add a health check endpoint with a test"
```

It combines two ideas:

- **4D context.** Before Claude thinks, a hook hands it a small slice (about 1,500 tokens) of four dimensions: files (D1), symbols (D2), the calls between them (D3), and time (D4: recent commits plus verified lessons from past mistakes). Pull requests come out right the first time instead of collecting the same review comments.
- **The dark factory.** A factory with the lights off has no people inside. You describe the work once; Claude plans, builds test-first, checks itself, and ships. There are no approval steps. It stops only when your checks pass or a cap you set is hit.

> Requires Node 18.17+, git, and [Claude Code](https://claude.com/claude-code) (signed in). The one-line installer above sets all of these up. Works on macOS, Linux and Windows, with GitHub and Bitbucket (Cloud and Server/Data Center).

---

## Quick start

```bash
cd your-repo
npx lightsout-harness init      # adds the setup, backs up anything it changes
npx lightsout-harness doctor    # checks that everything is ready
npx lightsout-harness run "describe what to build"
```

After `init`, open Claude Code in the repo as usual. The first time, Claude Code asks you to trust the folder: say yes, because Claude Code only runs a project's hooks in trusted folders.

---

## What `init` adds

| Piece | Where | What it does |
| --- | --- | --- |
| Context hook | `.claude/lightsout/hooks/retrieve-context.mjs` | On every prompt: matching files and symbols, their callers, recent commits, and the lessons that apply. Capped at about 1,500 tokens. |
| Session hook | `.claude/lightsout/hooks/session-start.mjs` | Brings the code graph up to date (time-boxed; a huge repo finishes in the background), names the hot spots and the dashboard address. |
| Edit hook | `.claude/lightsout/hooks/graph-update.mjs` | After every Edit or Write, queues the file and wakes a background worker that syncs it into the graph (and Neo4j). Never makes Claude wait. |
| Guard hook | `.claude/lightsout/hooks/guard.mjs` | Blocks reading or printing secrets (`.env`, keys, certificates), dumping the environment, force-pushing shared branches, and deleting the root or home folder. |
| Done gate | `.claude/lightsout/hooks/done-gate.mjs` | When Claude says it's done, runs your checks. If one fails, Claude keeps working. Strike 2 brings in the Opus architect, strike 3 the Fable oracle. After 5 strikes it stops and writes `.lightsout/blockers.md`. |
| Subagents | `.claude/agents/lightsout-*.md` | `architect` (Opus) plans. `builder` (Sonnet) writes code test-first. `scout` (Haiku) searches and runs tests. `reviewer` (Sonnet) reviews the diff. `lesson-reviewer` (Haiku) verifies lessons. `oracle` (Fable) is only for the hardest calls. |
| Skills | `.claude/skills/lightsout-*` | `lightsout-factory` (the whole flow), `lightsout-ship` (GitHub and Bitbucket), `lightsout-lessons` (memory), `lightsout-neo4j` (sets up the code graph in Neo4j and the dashboard, no questions asked). |
| Blueprints | `.claude/lightsout/blueprints/` | App skill packs (like `erp`) that `run --blueprint` points Claude to, plus the MCP smoke check. |
| Rules | `CLAUDE.md` | A short managed block between `lightsout:start` and `lightsout:end`. Your own text is never touched. |
| Config | `.lightsout/config.json` | Checks, caps, models, ship mode. Your test and lint commands are detected for Node, Java (Maven, Gradle), Python, Go, Rust, .NET and Ruby. |
| Memory | `.lightsout/lessons.md` | Verified lessons: what broke, the fix, the rule, and the evidence. |
| Code graph | `.lightsout/graph.json` (and Neo4j) | Files, symbols, imports resolved to files, which symbols each file calls, tests and the files they cover, and recent commits. Built only from files git tracks, so ignored files such as `.env` are never indexed. |
| Neo4j queries | `.claude/lightsout/neo4j/queries.cypher` | Saved queries for Neo4j Browser: the same views as the dashboard. |

All hooks are plain Node scripts with no dependencies, started as `node <script>` (exec form), so they behave the same on Windows without Git Bash. Every hook **fails open**: if a hook crashes, it logs to `.lightsout/state/hook-errors.log` and gets out of the way.

Running `init` again updates everything in place. Your own settings, hooks, deny rules and config values are kept.

---

## How `run` works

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

The defaults are 60 minutes, $20 and 6 rounds. Change them in `.lightsout/config.json` or per run:

```bash
npx lightsout-harness run "add CSV export to the orders page" --minutes 90 --usd 30 --rounds 8
```

The money cap is passed to Claude on every call, with what's left (`--max-budget-usd`, or `maxBudgetUsd` in the SDK). The time cap kills the whole process tree, on Windows too. Each run writes `.lightsout/runs/<id>/report.md` with every call, its cost and the check results.

### Engines: Agent SDK or CLI

`run` can talk to Claude two ways. Both use the same models, caps, checks, hooks and exit codes.

| Engine | How | When |
| --- | --- | --- |
| `sdk` | Drives Claude in-process with the [Claude Agent SDK](https://www.npmjs.com/package/@anthropic-ai/claude-agent-sdk). The six harness subagents are registered in code, and the guard also runs as an in-process hook. | Default when the SDK is installed. |
| `cli` | Spawns `claude -p` for each step. | Default otherwise, or when you name a binary with `--claude`. |

The SDK is optional, so `npx lightsout-harness` still installs nothing extra. To use it:

```bash
npm install @anthropic-ai/claude-agent-sdk   # in your repo
npx lightsout-harness run "..." --engine sdk # or set "engine": "sdk" in .lightsout/config.json
```

`--engine cli` (or `"engine": "cli"`) forces the CLI. With `--engine sdk` and no SDK installed, the run stops with exit code `3` and says what to install.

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

---

## Code graph (Neo4j)

Big apps need a real map. The harness keeps one: every file, symbol, import, call, test and the files each test covers, plus recent commits and lessons. It lives in **Neo4j** (a graph database) when it can run on your computer, and in `.lightsout/graph.json` always, as the fallback.

```bash
npx lightsout-harness graph up       # start this repo's Neo4j, set its password, build the schema, sync
npx lightsout-harness graph status   # is it up, how big is the graph, when was the last sync
npx lightsout-harness graph sync     # sync what changed (resumes a partial sync on a huge repo)
npx lightsout-harness graph rebuild  # wipe and rebuild it from the code
npx lightsout-harness graph down     # stop it; the data stays
npx lightsout-harness graph queries  # saved queries to paste into Neo4j Browser
```

What happens:

- **Install, no clicks.** `setup` picks the most reliable way for your computer: Docker when it's running (any OS; image `neo4j:2026-community`), else Homebrew on a Mac, Neo4j's own apt or yum repo on Linux, or Java 21 plus the official server zip on Windows. If a step needs your password (Linux `sudo`), it prints that one line for you to type.
- **One Neo4j per repo**, on its own local ports, listening on 127.0.0.1 only.
- **The password** is a new random 32-character one, saved only in `.lightsout/secrets/neo4j.json`: gitignored, owner-only, never printed or logged, and blocked for Claude by the guard hook. Lost it? `graph up` starts that repo's database over with a new one; the graph is rebuilt from your code.
- **Claude reads it.** Before every prompt, the context hook asks Neo4j for the matching files, their callers, the blast radius of a change (callers of callers), the tests that cover them and the hot spots. It has 0.8 seconds. Slow, down or broken? It uses `graph.json` instead, silently, and skips Neo4j for 30 seconds.
- **Always current.** Every Edit or Write is synced a moment later by a background worker; `run` syncs at the end of every round; the session hook catches up on anything else. Only files whose content changed are sent, in batches (`UNWIND`/`MERGE`), with a time cap per sync and resume.
- **Sized for 100k+ files.** Updates stat files and re-read only changed ones; indexing and syncing stop at a time budget and pick up where they stopped. Change the memory for big graphs in `.lightsout/config.json` (`graph.neo4j.heap`, `graph.neo4j.pagecache`), then run `graph down` and `graph up`.

Neo4j can't run here? Everything still works on `graph.json`; `doctor` and `graph status` say so in one line. Details, sources and limits: [docs/neo4j.md](docs/neo4j.md).

### Grounding: built for an AI-only workflow

The graph is for Claude first. It keeps Claude building against the real code instead of guessing:

- **Before every edit**, Claude gets the file's real map: what it defines, which files use which of its names, what it imports, and the tests to run. A new file gets the names already in its folder. From Neo4j in a 250 ms budget, or `graph.json` on smaller repos.
- **After every edit**, a check flags imports of files or packages that don't exist, named imports the target doesn't define, and calls of names nothing defines (JavaScript and TypeScript; Python imports). Claude sees the flags at once, and the done gate fails until they're fixed.
- `npx lightsout-harness graph bench` times the lookups on your repo. Measured numbers, and what is not measured yet, are in [docs/neo4j.md](docs/neo4j.md#grounding-the-graph-is-for-claude-first).

## Dashboard

```bash
npx lightsout-harness dashboard                # opens on http://127.0.0.1:4747/ (Ctrl+C stops it)
npx lightsout-harness dashboard --background   # keep it running
```

A live, read-only page for the owner and the team, on this computer only:

- **Architecture map**: folders and files as circles sized by file count, imports as arrows. Zoom, pan, click a folder to open it. Big repos are clustered by folder, so even 100k files show as a few hundred circles per level.
- **Hot spots**: the files that change most and the files most depended on.
- **Test coverage map**: per module, how many files have a test that covers them, and the untested files that matter most.
- **Build progress**: the current `run`, its rounds, check results, money, time and round caps.
- **Lessons learned** and **recent activity** (syncs, rounds, commits).

It refreshes itself every time the graph syncs, so during a build it changes as Claude writes code, and after the build it stays current as you work. `run` starts it in the background and puts its address in `report.md`. Dark and light themes, keyboard navigation, and a menu button on phones. No outside requests: plain HTML, CSS and JS served by the harness.

## Blueprints

A blueprint is a skill pack Claude reads before it builds a kind of app, so it doesn't start from zero. The first one is **`erp`**: a small-plant ERP.

```bash
npx lightsout-harness blueprint list
npx lightsout-harness blueprint show erp
npx lightsout-harness run --blueprint erp "20-person machine shop. We buy aluminum bar, machine brackets, ship UPS, print 4x6 Zebra labels."
```

Or set `"blueprint": "erp"` in `.lightsout/config.json`.

What the `erp` pack holds (about 17 KB): items and units, BOMs, suppliers and purchase orders, receiving, inventory by location with lots and serials, work orders and routing steps, sales orders, pick/pack/ship, labels (ZPL and PDF, Code 128, GS1-128, QR), invoices, and an audit log on every write. Each module lists its fields, its state machine, the rules that must always hold (on-hand never below zero, received never more than ordered plus tolerance), and the tests Claude must write first. A short guide turns the owner's plain words into `erp.config.json` (modules, units, label formats, roles).

With `--blueprint`:

1. `init` puts the pack in `.claude/lightsout/blueprints/` (protected: a run can't edit it).
2. The plan and build prompts tell Claude to read it first.
3. Before the first build round, the harness copies the MCP ops server into `ops/mcp/` (only if it isn't there) and adds a check, `mcp-smoke`, that starts the server and lists its tools. The work isn't green until that passes too.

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
real print jobs, email, accounting and EDI exchange. See [examples/machine-shop/README.md](examples/machine-shop/README.md).

## Try the demo

See the whole idea in one command: a 20-person machine shop, described in one paragraph, with a finished ERP that Claude runs over MCP. No Claude account needed.

```bash
npx lightsout-harness demo machine-shop            # copy it to a new folder and run a day in the plant
npx lightsout-harness demo machine-shop --serve    # same, then keep the dashboard open
npx lightsout-harness demo machine-shop --build    # Claude builds the ERP from the paragraph (uses your plan)
```

The day runs only through the MCP tools: what's late, receive a purchase order (new bar goes to QA hold), print lot labels, take a customer order, make the parts step by step, ship three orders UPS with labels, and read the audit log. Each step prints one plain line. The reference app is in [`examples/machine-shop/`](examples/machine-shop/).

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

---

## Safety

- **Secrets.** The guard hook and deny rules in `.claude/settings.json` stop Claude from reading `.env` files, keys and certificates. During a run, Claude Code starts with secret-looking environment variables removed (anything named like `*TOKEN*`, `*SECRET*`, `*PASSWORD*` or `*API_KEY*`). Only what Claude needs to sign in, plus what you list in `secrets.passEnv`, gets through. Check output and run logs are redacted.
- **Backups.** Before `init` changes any file, it copies the original to `.lightsout/backups/<id>/`.
- **Undo init:** `npx lightsout-harness restore`. This puts changed files back and removes added ones. Files that grew since setup, like your lessons, are kept in the backup folder instead of being deleted.
- **Undo a run:** `npx lightsout-harness restore --run <id>`. This switches back to the branch you started from. The run's branch is kept unless you add `--delete-branch`.
- **One run at a time.** A lock file stops two runs from sharing one repo.
- **Permissions.** Runs use Claude Code's `auto` permission mode and answer no permission prompts (`--permission-prompts none`), so nothing waits for a person. `--permission-mode bypassPermissions` exists for throwaway sandboxes only.

---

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

The context hook loads only the lessons whose folder tags match the files in play, about three at a time. `npx lightsout-harness lessons prune` drops expired lessons and merges duplicates.

---

## What the plugin runs and connects to

Everything runs on your own computer. The plugin sends nothing to its author and collects no data. See [PRIVACY.md](PRIVACY.md).

- **Hooks** run `node` on files in this plugin (`harness/hooks/`) at session start, on each prompt, before and after each edit, and when Claude says it's done. They read your repo, write state to `.lightsout/` in it, and run your project's own checks (like `npm test`). They talk only to Neo4j on your computer (`127.0.0.1` or `localhost`), and fall back to `.lightsout/graph.json` when Neo4j isn't running.
- **The guard hook** blocks reads of `.env` files, keys and certificates, and blocks commands that print secrets or force-push over your work.
- **Skills** tell Claude how to run the factory, curate lessons, set up Neo4j and ship. When you ask Claude to ship, it uses your own `gh` sign-in or `GH_TOKEN` to open a pull request on `github.com` / `api.github.com`, or your `BITBUCKET_TOKEN` for `api.bitbucket.org` or your own Bitbucket server. Tokens are only sent to that host.
- **Neo4j setup** (the `lightsout-neo4j` skill and `npx lightsout-harness setup`) may download Neo4j Community Edition (GPL v3) from Docker Hub (`registry-1.docker.io`), Neo4j's own servers (`dist.neo4j.org`, `debian.neo4j.com`, `yum.neo4j.com`) or Homebrew. Its password is random, stored only in `.lightsout/secrets/neo4j.json`, and never printed.
- **Computer setup** (`npx lightsout-harness setup`) installs only the tools that are missing: Git, Claude Code (from `claude.ai`), the GitHub CLI and Neo4j. With `--full` it adds uv (from `astral.sh`) and Graphify (from `pypi.org` / `files.pythonhosted.org`). On a Mac it may first install Homebrew (from `raw.githubusercontent.com`). Package managers (Homebrew, winget, apt, dnf, pacman, zypper) download from their own usual servers.
- **`npx lightsout-harness run`** drives Claude through Claude Code or the Claude Agent SDK, which talks to `api.anthropic.com` with your own Claude sign-in, the same as using Claude Code yourself.
- **The dashboard** (`npx lightsout-harness dashboard`) serves a page only on `127.0.0.1`, and only answers requests addressed to that host.
- **The npx tool** (`npx lightsout-harness ...`) comes from `registry.npmjs.org`. It has no dependencies.

These hosts are also listed under `network.hosts` in `.claude-plugin/plugin.json`.

---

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
  "models": { "plan": "opus", "build": "sonnet", "scout": "haiku", "oracle": "fable" },
  "ship": "pr-automerge",
  "permissionMode": "auto",
  "engine": "auto",
  "blueprint": null,
  "context": { "tokenCap": 1500, "lessons": 3, "commits": 3, "files": 5 },
  "doneGate": { "enabled": true, "maxStrikes": 5, "checkTimeoutSec": 600 }
}
```

- A check with `needsEnv` is skipped, not failed, when those variables aren't set. It needs a service, not a code fix.
- No Fable on your plan? Run `npx lightsout-harness init --no-fable` and the oracle uses Opus.

## Commands

| Command | What it does |
| --- | --- |
| `setup [--full] [--dry-run] [--no-sign-in] [--no-init]` | Get this computer ready: install what's missing, sign in, add the setup to this repo. |
| `init [--dry-run] [--no-fable]` | Add or update the setup. |
| `run "<request>" [--minutes n] [--usd n] [--rounds n] [--ship mode] [--engine sdk\|cli] [--blueprint name] [--allow-dirty] [--no-branch]` | Run the factory. |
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

## Limits, honestly

- The code graph uses fast pattern matching, not a full parser. It's a map for finding things, not a compiler: calls and test coverage are best effort. For a deeper graph, `setup --full` installs [Graphify](https://github.com/safishamsi/graphify) and its Claude Code skill; run `graphify .` in your repo. The hooks still give the 1,500-token summary.
- The grounding check proves only what it can see on disk: JavaScript and TypeScript fully, Python imports only, other languages not yet. It is tuned to flag nothing it can't prove, so it can miss things. How much it lowers made-up code in real sessions is not measured yet.
- Neo4j Community Edition is one server (no cluster), licensed GPL v3. The harness only installs and talks to it; it doesn't ship Neo4j's code, and the harness stays MIT. Windows without Docker needs Java 21. Linux without Docker or apt/yum gets a link. See [docs/neo4j.md](docs/neo4j.md).
- Lights-out only works as well as your checks. Weak tests mean weak proof. That's why the plan writes the acceptance tests first.
- Auto-merge needs it to be turned on for the repository (GitHub) or a green build status (Bitbucket). Otherwise the pull request stays open and the run report says so.

## Develop

```bash
npm test        # node:test, no dependencies; a fake `claude` and a fake Agent SDK drive the factory loop
npm run lint    # also syntax-checks install.sh (bash) and install.ps1 (PowerShell, on Windows)
LIGHTSOUT_LOCAL=$PWD bash install.sh --dry-run   # try the installer against this checkout
```

CI runs on Ubuntu, macOS and Windows with Node 18, 20 and 22.

## License

MIT © Isiah Chillous
