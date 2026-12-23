# lightsout-harness

**A lights-out software factory for Claude Code.** One command sets up your computer and your repo. One more builds what you ask for, with no person in the loop.

## Start here (no tech skills needed)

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

Then it signs you in. Your browser opens for **Claude** (you need a Pro, Max, Team or Enterprise plan) and for **GitHub**. It never sees or saves your passwords. Last, if you ran it inside a project folder, it adds the harness to that project.

**3. Want the extras too?** Graphify (turns your code into a knowledge graph) and Neo4j (a database to explore that graph):

```bash
curl -fsSL https://raw.githubusercontent.com/ichillous/lightsout-harness/main/install.sh | bash -s -- --full
```

```powershell
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/ichillous/lightsout-harness/main/install.ps1))) -Full
```

Already have Node? The same setup is one command: `npx lightsout-harness setup` (add `--full` for the extras). Run it again any time: it skips what's already there and fixes what's missing. Check everything with `npx lightsout-harness doctor`.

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

1. Find the operating system. macOS or Linux: run `curl -fsSL https://raw.githubusercontent.com/ichillous/lightsout-harness/main/install.sh | bash`. Windows: run `irm https://raw.githubusercontent.com/ichillous/lightsout-harness/main/install.ps1 | iex` in PowerShell. For Graphify and Neo4j too, add `-s -- --full` (bash) or use the `-Full` form above (PowerShell). Run it from their project folder if they have one, so the harness is added there too.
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
| Session hook | `.claude/lightsout/hooks/session-start.mjs` | Rebuilds the code graph when `HEAD` moves (time-boxed, so huge repos never stall). |
| Guard hook | `.claude/lightsout/hooks/guard.mjs` | Blocks reading or printing secrets (`.env`, keys, certificates), dumping the environment, force-pushing shared branches, and deleting the root or home folder. |
| Done gate | `.claude/lightsout/hooks/done-gate.mjs` | When Claude says it's done, runs your checks. If one fails, Claude keeps working. Strike 2 brings in the Opus architect, strike 3 the Fable oracle. After 5 strikes it stops and writes `.lightsout/blockers.md`. |
| Subagents | `.claude/agents/lightsout-*.md` | `architect` (Opus) plans. `builder` (Sonnet) writes code test-first. `scout` (Haiku) searches and runs tests. `reviewer` (Sonnet) reviews the diff. `lesson-reviewer` (Haiku) verifies lessons. `oracle` (Fable) is only for the hardest calls. |
| Skills | `.claude/skills/lightsout-*` | `lightsout-factory` (the whole flow), `lightsout-ship` (GitHub and Bitbucket), `lightsout-lessons` (memory). |
| Blueprints | `.claude/lightsout/blueprints/` | App skill packs (like `erp`) that `run --blueprint` points Claude to, plus the MCP smoke check. |
| Rules | `CLAUDE.md` | A short managed block between `lightsout:start` and `lightsout:end`. Your own text is never touched. |
| Config | `.lightsout/config.json` | Checks, caps, models, ship mode. Your test and lint commands are detected for Node, Java (Maven, Gradle), Python, Go, Rust, .NET and Ruby. |
| Memory | `.lightsout/lessons.md` | Verified lessons: what broke, the fix, the rule, and the evidence. |
| Code graph | `.lightsout/graph.json` | Files, symbols and imports. Built only from files git tracks, so ignored files such as `.env` are never indexed. |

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

## Also a Claude Code plugin

The repo is also a plugin marketplace. Inside Claude Code:

```
/plugin marketplace add ichillous/lightsout-harness
/plugin install lightsout-harness@lightsout
```

The plugin brings the hooks, subagents and skills to every repo. Use `npx lightsout-harness init` when you want the setup committed to one repo for the whole team. If both are installed, the plugin's hooks step aside in repos that have the `init` setup, so nothing runs twice.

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
| `doctor` | Check Node, git, Claude Code, sign-ins, config, hooks, graph, and the optional extras. |
| `graph` | Rebuild the code graph now. |
| `context "<prompt>"` | Show the 4D context a prompt would get. |
| `lessons prune` | Tidy the lessons file. |

## Limits, honestly

- The code graph uses fast pattern matching, not a full parser. It's a map for finding things, not a compiler. For a deeper graph, `setup --full` installs [Graphify](https://github.com/safishamsi/graphify) and its Claude Code skill; run `graphify .` in your repo. The hooks still give the 1,500-token summary.
- Neo4j on Linux has no one-line install, so `setup --full` links to Neo4j's Linux guide instead. On a Mac it installs the Neo4j server with Homebrew (start it with `neo4j console`); on Windows it installs Neo4j Desktop.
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
