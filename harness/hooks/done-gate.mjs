#!/usr/bin/env node
// Stop: the done gate. Claude cannot say "done" until the project checks pass.
// Strike 2 calls in the Opus architect, strike 3 the Fable oracle. After maxStrikes it lets
// Claude stop and writes a blocker note, so a session never loops forever.
// During `lightsout-harness run` (LIGHTSOUT_RUN=1) the harness runs the checks itself, so this stays quiet.
// During `lightsout-harness build`, a builder session gets the handoff gate instead: it cannot stop with
// uncommitted work or without its note in .lightsout/build/progress.md (at most 2 reminders).
import fs from 'node:fs';
import path from 'node:path';
import { runHook, loadConfig, stateDir, readJson, writeJson, CONFIG_DIR } from './lib/common.mjs';
import { runChecks, summarizeFailures } from './lib/checks.mjs';
import { recheckFlags, flagsCheckResult } from './lib/verify.mjs';
import { dirtyFiles, headSha, isRepo, workFingerprint } from './lib/git.mjs';

await runHook('done-gate', async (input, root) => {
  if (process.env.LIGHTSOUT_RUN === '1') {
    if (process.env.LIGHTSOUT_BUILD_ROLE === 'builder' && isRepo(root)) handoffGate(input, root);
    return;
  }
  if (!isRepo(root)) return;
  const cfg = loadConfig(root);
  if (!cfg.doneGate.enabled) return;
  // Open grounding flags (made-up imports or calls) count as a failing check. A checker error counts as none.
  let flags = [];
  try {
    flags = recheckFlags(root);
  } catch {
    flags = [];
  }
  if (!cfg.checks.length && !flags.length) return;

  const sid = String(input.session_id || 'default').replace(/[^\w-]/g, '_').slice(0, 80);
  const file = path.join(stateDir(root), 'sessions', `${sid}.json`);
  const st = readJson(file, { startHead: null, strikes: 0, lessonAsked: false });
  const head = headSha(root);
  const dirty = dirtyFiles(root).filter((f) => !f.startsWith('.lightsout/'));
  const fingerprint = workFingerprint(root);

  // Nothing changed since the session started, or since the last green run: nothing to check.
  if (!flags.length) {
    if (st.startFingerprint && fingerprint === st.startFingerprint && !st.failedOnce) return;
    if (!st.startFingerprint && !dirty.length && st.startHead && head === st.startHead) return;
    if (st.greenAt === fingerprint) return;
  }

  let { ok, results } = cfg.checks.length ? await runChecks(cfg.checks, { cwd: root, timeoutSec: cfg.doneGate.checkTimeoutSec }) : { ok: true, results: [] };
  if (flags.length) {
    ok = false;
    results = [...results, flagsCheckResult(flags, root)];
  }
  if (!ok) {
    st.strikes = (st.strikes || 0) + 1;
    st.failedOnce = true;
    if (st.strikes > cfg.doneGate.maxStrikes) {
      appendBlocker(root, results, st.strikes - 1);
      st.strikes = 0;
      writeJson(file, st);
      return; // let it stop; the blocker note says why
    }
    writeJson(file, st);
    const advice =
      st.strikes >= 3
        ? 'Strike 3+: this bug survived 3 tries. Ask the lightsout-oracle subagent (Fable) for the root cause and a regression test before you change code again.'
        : st.strikes === 2
          ? 'Strike 2: ask the lightsout-architect subagent (Opus) to rethink the approach before the next try.'
          : 'Fix the code so the checks pass. Never skip, disable or delete a test to get green.';
    block(`Done gate: checks failed (strike ${st.strikes} of ${cfg.doneGate.maxStrikes}).\n${advice}\n\n${summarizeFailures(results)}`);
    return;
  }

  st.greenAt = fingerprint;
  const fixedSomething = st.failedOnce && !st.lessonAsked;
  st.strikes = 0;
  if (fixedSomething) {
    st.lessonAsked = true;
    writeJson(file, st);
    block(
      'Done gate: all checks pass. Something broke and got fixed in this session, so save the lesson:\n' +
        `1. Write one candidate to ${CONFIG_DIR}/lessons/inbox/${sid}.md with: tags (folders), broke, fix, rule, evidence (commit or diff, and which check went red to green).\n` +
        '2. Ask the lightsout-lesson-reviewer subagent to verify it against the code and the tests. It appends verified lessons to .lightsout/lessons.md and deletes the candidate.\n' +
        'Then you can finish.'
    );
    return;
  }
  writeJson(file, st);
});

/** Builder sessions in `lightsout-harness build` end with a commit and a progress note. */
function handoffGate(input, root) {
  const sid = String(input.session_id || 'default').replace(/[^\w-]/g, '_').slice(0, 80);
  const file = path.join(stateDir(root), 'sessions', `${sid}.json`);
  const st = readJson(file, {});
  const reminders = st.handoffReminders || 0;
  if (reminders >= 2) return;
  const missing = [];
  const dirty = dirtyFiles(root).filter((f) => !f.startsWith('.lightsout/'));
  if (dirty.length) missing.push(`commit your work (${dirty.length} changed file(s), e.g. ${dirty.slice(0, 3).join(', ')}): git add -A && git commit -m "feat(${process.env.LIGHTSOUT_BUILD_FEATURE || 'feature'}): <what>"`);
  const started = Date.parse(st.startedAt || '') || 0;
  let noteAt = 0;
  try {
    noteAt = fs.statSync(path.join(root, CONFIG_DIR, 'build', 'progress.md')).mtimeMs;
  } catch {
    noteAt = 0;
  }
  if (started && noteAt < started) missing.push(`add your handoff note at the end of ${CONFIG_DIR}/build/progress.md (what you did, the files, how to check it, what is next), then commit it`);
  if (!missing.length) return;
  st.handoffReminders = reminders + 1;
  writeJson(file, st);
  block(`Before you stop:\n${missing.map((m) => `- ${m}`).join('\n')}\nThe harness checks the feature after you stop; only it decides whether it passed.`);
}

function block(reason) {
  process.stdout.write(JSON.stringify({ decision: 'block', reason }));
}

function appendBlocker(root, results, strikes) {
  const f = path.join(root, CONFIG_DIR, 'blockers.md');
  const failed = results.filter((r) => !r.ok).map((r) => `${r.name} (exit ${r.code})`).join(', ');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.appendFileSync(f, `- ${new Date().toISOString()} · stopped after ${strikes} strikes · still failing: ${failed}\n`);
}
