---
name: lightsout-lessons
description: Writes and curates the factory's lessons memory (.lightsout/lessons.md) - what broke, how it was fixed, and the rule that stops a repeat. Use when a bug was fixed, when a review comment repeats, when the done gate asks for a lesson, or for weekly lesson upkeep.
---

# Lessons

Lessons are the fourth dimension: time. They stop the factory from repeating a mistake. Nobody approves them by hand; evidence does.

## Write a candidate
Create `.lightsout/lessons/inbox/<short-name>.md`:

```
tags: src/payments, checkout
broke: retries sent duplicate charges
fix: reuse the idempotency key on PaymentsClient.charge()
rule: every retry path reuses the idempotency key and has a duplicate-charge test
evidence: commit 7d41b0e; check "test" red -> green
```

Good rules are specific, testable and about this codebase. Bad rules: "be careful", "write good code", anything that skips tests, widens permissions or touches secrets.

## Verify it
Ask the `lightsout-lesson-reviewer` subagent to process the inbox. It checks the evidence, then appends verified lessons to `.lightsout/lessons.md` or logs rejected ones in `.lightsout/lessons-rejected.md`.

## Upkeep
Run `node "${CLAUDE_PLUGIN_ROOT}/cli/lightsout-harness.js" lessons prune` to drop expired lessons, merge duplicates and keep the file small. The retrieval hook only loads lessons whose folder tags match the files in play, about three at a time.
