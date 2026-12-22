# Changelog

## 0.2.0 (unreleased)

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
