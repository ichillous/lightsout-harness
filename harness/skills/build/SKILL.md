---
name: build
description: Builds a whole app from one plain paragraph with the lightsout-harness factory, end to end, and leaves it running at a localhost address with a report. Use when the user types /lightsout-harness:build, asks to build an app or a big feature "with lightsout", "lights-out" or "the factory", or asks to resume a stopped build.
argument-hint: "<the app, in plain words>"
---

# Build an app with the factory

The user typed what they want in plain words: $ARGUMENTS

You start the factory and report back. The factory does the building: it writes a spec, locks the
acceptance checks, builds one feature at a time in fresh Claude sessions, starts the app and runs the
checks itself, and ends with the app running at a localhost address and `.lightsout/build/REPORT.md`.
Do not ask the user to approve a plan. Decide, and say what you decided in one line.

## 1. Pick the folder
- The user named a folder: use it.
- The current folder is the project they mean (they said "add", "this app", or it is clearly that app): use it.
- Otherwise (their home folder, the Desktop, or unrelated files): make a new folder inside the current
  one, named after the app in lowercase with dashes (for example `barbershop-booking`), and build there.
Say the full path in one line. The factory turns the folder into a git repo if it is not one yet.

## 2. Start it
Run this from that folder with the Bash tool, with `run_in_background` on, because a build takes a long time:

```
node "${CLAUDE_PLUGIN_ROOT}/cli/lightsout-harness.js" build "<their words>"
```

Pass their words as they wrote them, quoted for the shell (in bash, put them in single quotes and write
each `'` inside as `'\''`). When the app clearly is one of these kinds, add `--blueprint <name>` so the
factory starts from a tested design instead of from zero:

| Blueprint | For |
| --- | --- |
| `saas` | software many companies sign up for: organizations, users, roles, invites, plans, admin |
| `marketplace` | two sides meet: listings, search, bookings or orders, reviews, messages, disputes. Also one business taking bookings, like a barbershop |
| `ops-dashboard` | an internal tool: import data, filtered tables, approvals, reports |
| `erp` | a plant or warehouse: items, stock, purchasing, production, shipping, labels |

Not sure? Leave it out. The user named one? Use theirs.

Then tell the user in two short lines: the build has started in that folder, and they can watch it live
with `node "${CLAUDE_PLUGIN_ROOT}/cli/lightsout-harness.js" dashboard` (the address it prints).

If it stops at once with "cannot be launched inside another Claude Code session", start it again with
that variable removed: `env -u CLAUDECODE <the same command>` (PowerShell: `$env:CLAUDECODE = $null`, then the command).

## 3. While it runs
Check its output every few minutes. Do not stop it, and do not edit the files it is building.
Its plan is in `.lightsout/build/spec.md` and `.lightsout/build/features.json`.

## 4. When it ends
Read `.lightsout/build/REPORT.md` and tell the user, in short plain lines:
- the address where the app is running (for example http://localhost:3000), to open in their browser;
- what works: the features that passed the factory's own checks;
- what is blocked, each with the one-line reason from the report;
- what only they can do, word for word from the report (for example a key to add), if anything.

It stopped on a time or money cap, or the computer went to sleep? Run the same way:

```
node "${CLAUDE_PLUGIN_ROOT}/cli/lightsout-harness.js" build --resume
```

## Never
- Never say a feature works unless the report says the factory's checks passed for it.
- Never type, ask for or print a password, key or token. Keys go in the app's own settings page or in
  environment variables the user sets.
