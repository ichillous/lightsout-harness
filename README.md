# lightsout-harness

**Describe an app in one paragraph. Claude builds it feature by feature, the harness checks every feature itself, and you get the app running on your computer.** A lights-out software factory for Claude Code, made for big apps.

## Type this, get this

In Claude Code, add the plugin (once):

```
/plugin marketplace add ichillous/lightsout-harness
/plugin install lightsout-harness@lightsout
```

Then say what to build:

```
/lightsout-harness:build A booking app for a barbershop with three barbers, 30-minute slots, online booking, text reminders and reviews.
```

Or from a terminal, in a new folder (needs Node.js 18.17+ and git):

```bash
npx -y github:ichillous/lightsout-harness build "A booking app for a barbershop with three barbers, 30-minute slots, online booking, text reminders and reviews."
```

**You get:** the app running at a localhost address (for example http://localhost:3000) and `.lightsout/build/REPORT.md`, which says what works, what is blocked and why, and anything only you can do (like adding a payment key).

## What happens

1. **Spec.** Claude turns your paragraph into a spec and a feature list (`.lightsout/build/spec.md`, `features.json`).
2. **Locked checks.** A separate Claude session writes the acceptance checks. The sessions that build can't change them.
3. **One feature at a time**, each in a fresh Claude session, test first, using a code graph of the real code, with a check that flags imports and calls of things that don't exist.
4. **The harness is the judge.** The harness itself, not Claude, starts the app and runs the checks. A feature passes only on green. It gets up to 3 fix tries, then it is marked blocked and the build moves on.
5. **Reviews** at each milestone look at the whole app.
6. **Stopped?** A cap, a crash or a sleeping laptop loses nothing: `build --resume` picks up where it stopped.
7. **Done.** The app is left running, with the report. Watch it all live on the dashboard (the `dashboard` command): the code map, the checks, money and time.

No one approves a plan. The only things that stop it are green checks or a cap you set.

### Build options

| Option | What it does |
| --- | --- |
| `--dir <folder>` | Build there (made if missing) instead of the current folder. |
| `--resume` | Carry on after a cap, a crash or Ctrl-C. Running `build` again in the same folder does the same. |
| `--fresh` | Start over. The old plan is moved aside, not deleted. |
| `--stop` | Stop the app a finished build left running. |
| `--no-start` | Don't leave the app running at the end. |
| `--blueprint <name>` | Start from a tested design (below). `none` starts from zero. |
| `--minutes <n>`, `--usd <n>`, `--sessions <n>` | Caps for this one `build` command. Defaults: 480 minutes, $150, 300 Claude sessions. `--resume` starts with a fresh allowance. |
| `--session-minutes <n>`, `--session-usd <n>` | Caps for one Claude session. Defaults: 45 minutes, $10. |
| `--tries <n>` | Fix tries per feature before it is marked blocked. Default 3. |

`run` is another name for `build`. `run --classic` (or `run` with `--rounds`) keeps the older loop: one plan, one build session and a fix loop for a change to an existing repo, with caps of 60 minutes, $20 and 6 rounds. You can start `build` from inside Claude Code: its own Claude sessions start clean.

## Honest status

This is new. The factory loop is tested end to end with a fake Claude, on Mac, Windows and Linux, but **no big real app has been built with it yet**. Expect rough edges on the first real builds, and [tell us what broke](https://github.com/ichillous/lightsout-harness/issues).

## Blueprints: start from a tested design

A blueprint is a skill pack Claude reads before it builds a kind of app: every module's fields, its states, the rules that must always hold, and the tests to write first. When your paragraph clearly fits one, `build` uses it and says so in one line (for example, a barbershop booking app gets `marketplace`). To choose, add `--blueprint <name>`; `--blueprint none` starts from zero.

| Blueprint | For |
| --- | --- |
| `saas` | software many companies sign up for: organizations, users, roles, invites, sign-in, plans and limits, audit log, admin |
| `marketplace` | two sides meet: listings, search, bookings or orders, payments-ready, reviews, messages, disputes. Also one business taking bookings |
| `ops-dashboard` | an internal tool: data import, filtered tables, approvals, reports, roles |
| `erp` | a plant or warehouse: items, stock, purchasing, production, shipping, labels, invoices, plus an MCP server so Claude can run it |

Details: [docs/reference.md#blueprints](docs/reference.md#blueprints).

## How to type a command

The package is not on npm yet, so `npx lightsout-harness` doesn't work. These do, and run the same CLI:

| Where you are | Type |
| --- | --- |
| Claude Code, with the plugin | `/lightsout-harness:build ...`, or just ask Claude (the skills know where the CLI is) |
| Any terminal | `npx -y github:ichillous/lightsout-harness <command>` |
| A repo set up with `init` | `node .lightsout/bin/lightsout.mjs <command>`, from the repo's top folder |

Every hint the harness prints uses the form that works where you are. Commands: `build`, `setup`, `init`, `doctor`, `dashboard`, `graph`, `blueprint`, `demo`, `restore`, `context`, `lessons`. Full list: [docs/reference.md#commands](docs/reference.md#commands).

Want the setup committed to one repo, so your whole team gets it? Run `npx -y github:ichillous/lightsout-harness init` there. It also writes the launcher in `.lightsout/bin/`. If both the plugin and `init` are there, the plugin's hooks step aside in that repo, so nothing runs twice.

## Try the demo (no Claude account needed)

```bash
npx -y github:ichillous/lightsout-harness demo machine-shop
```

A 20-person machine shop, described in one paragraph, with a finished ERP that Claude runs over MCP: receive a purchase order, print lot labels, take an order, make the parts, ship them, read the audit log. Each step prints one plain line.

---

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

Already have Node? The same setup is one command: `npx -y github:ichillous/lightsout-harness setup` (add `--full` for Graphify). Run it again any time: it skips what's already there and fixes what's missing. Check everything with `npx -y github:ichillous/lightsout-harness doctor`.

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
5. Finish with `npx -y github:ichillous/lightsout-harness doctor` and relay anything marked `FIX`.

Never type or ask for their passwords or tokens; every sign-in happens in their browser.

---

## What the plugin runs and connects to

Everything runs on your own computer. The plugin sends nothing to its author and collects no data. See [PRIVACY.md](PRIVACY.md).

- **Hooks** run `node` on files in this plugin (`harness/hooks/`) at session start, on each prompt, before and after each edit, and when Claude says it's done. They read your repo, write state to `.lightsout/` in it, and run your project's own checks (like `npm test`). They talk only to Neo4j on your computer (`127.0.0.1` or `localhost`), and fall back to `.lightsout/graph.json` when Neo4j isn't running.
- **The guard hook** blocks reads of `.env` files, keys and certificates, and blocks commands that print secrets or force-push over your work.
- **Skills** tell Claude how to build an app (`build`), run the factory, curate lessons, set up Neo4j and ship. They run the plugin's own copy of the CLI with `node`. When you ask Claude to ship, it uses your own `gh` sign-in or `GH_TOKEN` to open a pull request on `github.com` / `api.github.com`, or your `BITBUCKET_TOKEN` for `api.bitbucket.org` or your own Bitbucket server. Tokens are only sent to that host.
- **Blueprints** are text skill packs. They reach nothing.
- **`build` and `run`** drive Claude through Claude Code or the Claude Agent SDK, which talks to `api.anthropic.com` with your own Claude sign-in, the same as using Claude Code yourself. They start the app being built on your computer (localhost) to check it. That app installs its own packages from their usual registries (for example `registry.npmjs.org` or `pypi.org`), as any project would.
- **Neo4j setup** (the `lightsout-neo4j` skill and `setup`) may download Neo4j Community Edition (GPL v3) from Docker Hub (`registry-1.docker.io`), Neo4j's own servers (`dist.neo4j.org`, `debian.neo4j.com`, `yum.neo4j.com`) or Homebrew. Its password is random, stored only in `.lightsout/secrets/neo4j.json`, and never printed.
- **Computer setup** (`setup`) installs only the tools that are missing: Git, Claude Code (from `claude.ai`), the GitHub CLI and Neo4j. With `--full` it adds uv (from `astral.sh`) and Graphify (from `pypi.org` / `files.pythonhosted.org`). On a Mac it may first install Homebrew (from `raw.githubusercontent.com`). Package managers (Homebrew, winget, apt, dnf, pacman, zypper) download from their own usual servers.
- **The one-line installers and `npx -y github:ichillous/lightsout-harness`** download this repo from GitHub (`raw.githubusercontent.com`, `github.com`, `codeload.github.com`). It has no dependencies. The optional Claude Agent SDK, if you install it, comes from `registry.npmjs.org`.
- **The repo launcher** (`.lightsout/bin/lightsout.mjs`) runs the copy of the harness already on your computer. Only when it finds none does it download it from GitHub, the same way.
- **The dashboard** serves a page only on `127.0.0.1`, and only answers requests addressed to that host.

These hosts are also listed under `network.hosts` in `.claude-plugin/plugin.json`.

## Safety, in short

- **Secrets.** The guard hook and deny rules in `.claude/settings.json` stop Claude from reading `.env` files, keys and certificates. During `build` and `run`, Claude Code starts with secret-looking environment variables removed (anything named like `*TOKEN*`, `*SECRET*`, `*PASSWORD*` or `*API_KEY*`). Only what Claude needs to sign in, plus what you list in `secrets.passEnv`, gets through. The variables of a Claude Code session you started it from (like `CLAUDECODE`) are left out too. Check output and run logs are redacted.
- **Factory files are locked.** During `build` and `run`, Claude can't edit `.lightsout/config.json`, `.claude/settings.json`, `.claude/lightsout/` or the launcher in `.lightsout/bin/`.
- **Backups.** Before `init` changes any file, it copies the original to `.lightsout/backups/<id>/`.
- **Undo init:** `node .lightsout/bin/lightsout.mjs restore`. This puts changed files back and removes added ones. Files that grew since setup, like your lessons, are kept in the backup folder instead of being deleted.
- **Undo a run:** `node .lightsout/bin/lightsout.mjs restore --run <id>`. This switches back to the branch you started from. The run's branch is kept unless you add `--delete-branch`.
- **One run at a time.** A lock file stops two runs from sharing one repo.
- **Permissions.** Runs use Claude Code's `auto` permission mode and answer no permission prompts (`--permission-prompts none`), so nothing waits for a person. `--permission-mode bypassPermissions` exists for throwaway sandboxes only.

## Limits, honestly

- The code graph uses fast pattern matching, not a full parser. It's a map for finding things, not a compiler: calls and test coverage are best effort. For a deeper graph, `setup --full` installs [Graphify](https://github.com/safishamsi/graphify) and its Claude Code skill; run `graphify .` in your repo. The hooks still give the 1,500-token summary.
- The grounding check proves only what it can see on disk: JavaScript and TypeScript fully, Python imports only, other languages not yet. It is tuned to flag nothing it can't prove, so it can miss things. How much it lowers made-up code in real sessions is not measured yet.
- Neo4j Community Edition is one server (no cluster), licensed GPL v3. The harness only installs and talks to it; it doesn't ship Neo4j's code, and the harness stays MIT. Windows without Docker needs Java 21. Linux without Docker or apt/yum gets a link. See [docs/neo4j.md](docs/neo4j.md).
- **No big real build is proven yet.** The factory loop is tested with a fake Claude and a fake Agent SDK, and the blueprints are checked for shape, not by a finished app built from each. The first real big builds will find problems. Please report them in [Issues](https://github.com/ichillous/lightsout-harness/issues).
- Big builds use a lot of your Claude plan. Caps stop a build (by default 480 minutes, $150 or 300 sessions per `build` command); `build --resume` carries on later.
- Lights-out only works as well as your checks. Weak tests mean weak proof. That's why the plan writes the acceptance tests first.
- Auto-merge needs it to be turned on for the repository (GitHub) or a green build status (Bitbucket). Otherwise the pull request stays open and the run report says so.

## More

- [docs/reference.md](docs/reference.md): what `init` adds, how `build` works, the fix loop, caps and engines, ship modes, the code graph, the dashboard, blueprints, the owner portal, the MCP server, lessons, configuration and every command.
- [docs/neo4j.md](docs/neo4j.md): the code graph in Neo4j, grounding, measured numbers and limits.
- [examples/machine-shop/](examples/machine-shop/): the reference ERP the demo runs.

## Develop

```bash
npm test        # node:test, no dependencies; a fake `claude` and a fake Agent SDK drive the factory loop
npm run lint    # also syntax-checks install.sh (bash) and install.ps1 (PowerShell, on Windows)
LIGHTSOUT_LOCAL=$PWD bash install.sh --dry-run   # try the installer against this checkout
```

CI runs on Ubuntu, macOS and Windows with Node 18, 20 and 22.

## License

MIT © Isiah Chillous
