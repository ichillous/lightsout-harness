# lightsout-harness

**A lights-out software factory for Claude Code.** One command sets up any repo. One more builds what you ask for, with no person in the loop.

```bash
npx lightsout-harness init
npx lightsout-harness run "add a health check endpoint with a test"
```

It combines two ideas:

- **4D context.** Before Claude thinks, a hook hands it a small slice (about 1,500 tokens) of four dimensions: files (D1), symbols (D2), the calls between them (D3), and time (D4: recent commits plus verified lessons from past mistakes). Pull requests come out right the first time instead of collecting the same review comments.
- **The dark factory.** A factory with the lights off has no people inside. You describe the work once; Claude plans, builds test-first, checks itself, and ships. There are no approval steps. It stops only when your checks pass or a cap you set is hit.

> Requires Node 18.17+, git, and [Claude Code](https://claude.com/claude-code) (signed in). Works on macOS, Linux and Windows, with GitHub and Bitbucket (Cloud and Server/Data Center).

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

The money cap is passed to Claude Code as `--max-budget-usd` on every call, with what's left. The time cap kills the whole process tree, on Windows too. Each run writes `.lightsout/runs/<id>/report.md` with every call, its cost and the check results.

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
  "context": { "tokenCap": 1500, "lessons": 3, "commits": 3, "files": 5 },
  "doneGate": { "enabled": true, "maxStrikes": 5, "checkTimeoutSec": 600 }
}
```

- A check with `needsEnv` is skipped, not failed, when those variables aren't set. It needs a service, not a code fix.
- No Fable on your plan? Run `npx lightsout-harness init --no-fable` and the oracle uses Opus.

## Commands

| Command | What it does |
| --- | --- |
| `init [--dry-run] [--no-fable]` | Add or update the setup. |
| `run "<request>" [--minutes n] [--usd n] [--rounds n] [--ship mode] [--allow-dirty] [--no-branch]` | Run the factory. |
| `restore [<id>] [--list]` | Undo init. |
| `restore --run <id> [--delete-branch]` | Undo a run. |
| `doctor` | Check Node, git, Claude Code, sign-ins, config, hooks, graph. |
| `graph` | Rebuild the code graph now. |
| `context "<prompt>"` | Show the 4D context a prompt would get. |
| `lessons prune` | Tidy the lessons file. |

## Limits, honestly

- The code graph uses fast pattern matching, not a full parser. It's a map for finding things, not a compiler. For deeper graphs you can add a graph MCP server; the hooks still give the 1,500-token summary.
- Lights-out only works as well as your checks. Weak tests mean weak proof. That's why the plan writes the acceptance tests first.
- Auto-merge needs it to be turned on for the repository (GitHub) or a green build status (Bitbucket). Otherwise the pull request stays open and the run report says so.

## Develop

```bash
npm test        # node:test, no dependencies; a fake `claude` drives the factory loop
npm run lint
```

CI runs on Ubuntu, macOS and Windows with Node 18, 20 and 22.

## License

MIT © Isiah Chillous
