// `lightsout-harness build` end to end, with a scripted fake Claude (test/fixtures/fake-build.mjs)
// that writes a real tiny HTTP app. The harness starts that app and grades it for real.
// No network, no Claude account: real Claude is never called here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { stopBuiltApp } from '../src/build.mjs';
import { EXIT } from '../src/run.mjs';
import { cleanup } from './helpers.mjs';
import { gitOut, read, exists, features, byId, state, steps, fakeBuild } from './build-helpers.mjs';

test('build: an empty, non-git folder becomes a repo, a spec, locked checks and a running app', async () => {
  const { dir, s, logs, calls } = await fakeBuild({}, { start: true });
  try {
    assert.equal(s.exit, EXIT.GREEN, logs.join('\n'));
    // The folder was created and made a repo, on main, with a first commit.
    assert.ok(exists(dir, '.git'));
    assert.equal(gitOut(dir, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
    assert.match(gitOut(dir, 'log', '--format=%s'), /chore: start a new project/);
    // Phases in order, each a fresh session: spec, the tester per milestone, a builder per feature, a reviewer per milestone.
    assert.deepEqual(steps(calls), ['spec', 'acceptance', 'acceptance', 'build F001', 'build F002', 'review', 'build F003', 'build F004', 'review']);
    assert.ok(calls[0].structured, 'the spec asks for structured output');
    assert.ok(calls.every((c) => c.run === '1'));
    assert.deepEqual(calls.map((c) => c.model), ['opus', 'opus', 'opus', 'sonnet', 'sonnet', 'opus', 'sonnet', 'sonnet', 'opus']);
    // The tester may write checks but not app code; the reviewer may not edit at all.
    assert.deepEqual(calls[1].guard, { app: 'deny', check: 'allow' });
    assert.equal(calls[5].guard.edit, 'deny');
    // The memory on disk.
    for (const f of ['spec.md', 'features.json', 'progress.md', 'decisions.md', 'app.json', 'state.json', 'REPORT.md', 'acceptance/_lib.mjs', 'acceptance/F001.mjs', 'acceptance/F004.mjs']) assert.ok(exists(dir, `.lightsout/build/${f}`), f);
    assert.match(read(dir, '.lightsout/build/spec.md'), /## Done when/);
    assert.deepEqual(features(dir).map((f) => [f.id, f.status, f.tries]), [['F001', 'passed', 1], ['F002', 'passed', 1], ['F003', 'passed', 1], ['F004', 'passed', 1]]);
    assert.match(read(dir, '.lightsout/build/progress.md'), /harness: F004 passed/);
    assert.match(read(dir, '.lightsout/build/REPORT.md'), /4 of 4 features pass/);
    assert.equal(state(dir).phase, 'done');
    assert.equal(state(dir).totals.sessions, 9);
    // The project's checks became the repo's checks, so the done gate guards later hand edits.
    assert.deepEqual(JSON.parse(read(dir, '.lightsout/config.json')).checks.map((c) => c.cmd), ['node --check server.mjs']);
    // state.json and logs stay out of git; the plan and checks are committed.
    assert.equal(gitOut(dir, 'status', '--porcelain'), '');
    assert.ok(gitOut(dir, 'ls-files').includes('.lightsout/build/acceptance/F002.mjs'));
    assert.ok(!gitOut(dir, 'ls-files').includes('.lightsout/build/state.json'));
    // The app is left running, and says so in plain words.
    assert.ok(s.url, logs.join('\n'));
    assert.ok(logs.includes(`Your app is running. Open ${s.url}`));
    const r = await fetch(`${s.url.replace('localhost', '127.0.0.1')}/health`);
    assert.equal(r.status, 200);
    assert.equal(stopBuiltApp({ dir, log: () => {} }).stopped, true);
  } finally {
    stopBuiltApp({ dir, log: () => {} });
    cleanup(path.dirname(dir));
  }
});

test('build: a failing feature gets a fix session with the exact output, and a regression is caught', async () => {
  const { dir, s, calls } = await fakeBuild({ fail: { F002: 1 }, regress: { F003: 1 } });
  try {
    assert.equal(s.exit, EXIT.GREEN);
    assert.deepEqual(steps(calls), ['spec', 'acceptance', 'acceptance', 'build F001', 'build F002', 'fix F002', 'review', 'build F003', 'fix F003', 'build F004', 'review']);
    const f = byId(dir);
    assert.equal(f.F002.tries, 2);
    assert.equal(f.F003.tries, 2);
    const fix2 = calls.find((c) => c.stage === 'fix' && c.feature === 'F002');
    assert.match(fix2.prompt, /acceptance check F002 failed/);
    assert.match(fix2.prompt, /expected 201, got 500/);
    // F003's first try broke F002, which had passed: the harness ran F002's check again and said so.
    const fix3 = calls.find((c) => c.stage === 'fix' && c.feature === 'F003');
    assert.match(fix3.prompt, /REGRESSION: F002 passed before and fails now/);
    assert.match(read(dir, '.lightsout/build/progress.md'), /F003 try 1 of 3 failed: it broke F002, which passed before/);
    assert.ok(!exists(dir, 'routes/05-list.mjs'));
  } finally {
    cleanup(path.dirname(dir));
  }
});

test('build: a feature that never passes ends blocked with the reason, after the tester checks its own check', async () => {
  const { dir, s, logs, calls } = await fakeBuild({ never: ['F003'] });
  try {
    assert.equal(s.exit, EXIT.RED);
    const f = byId(dir);
    assert.equal(f.F003.status, 'blocked');
    assert.equal(f.F003.tries, 3);
    assert.match(f.F003.reason, /still failing after 3 tries/);
    assert.equal(f.F004.status, 'passed', 'the build moves on');
    assert.ok(steps(calls).includes('audit F003'));
    assert.equal(state(dir).audits.F003.verdict, 'check-right');
    // The last try escalates to the planning model.
    assert.equal(calls.filter((c) => c.feature === 'F003' && c.role === 'builder').pop().model, 'opus');
    const report = read(dir, '.lightsout/build/REPORT.md');
    assert.match(report, /3 of 4 features pass/);
    assert.match(report, /## What is left[\s\S]*F003 List notes: still failing/);
    assert.ok(logs.some((l) => /1 is blocked/.test(l)));
  } finally {
    cleanup(path.dirname(dir));
  }
});

test('build: a builder that says BLOCKED is taken at its word, and what depends on it is blocked too', async () => {
  const { dir, s, calls } = await fakeBuild({ claim: { F002: 'it needs a paid SMS key nobody gave me' }, never: ['F002'] });
  try {
    assert.equal(s.exit, EXIT.RED);
    const f = byId(dir);
    assert.equal(f.F002.status, 'blocked');
    assert.equal(f.F002.tries, 1, 'no more tries after an honest BLOCKED');
    assert.match(f.F002.reason, /paid SMS key/);
    assert.equal(f.F003.status, 'blocked');
    assert.match(f.F003.reason, /needs F002/);
    assert.ok(!calls.some((c) => c.feature === 'F003' && c.role === 'builder'), 'nothing is spent on a feature whose dependency is blocked');
    assert.ok(calls.find((c) => c.stage === 'audit').prompt.includes('paid SMS key'));
  } finally {
    cleanup(path.dirname(dir));
  }
});

test('build: a feature that keeps breaking earlier work is blocked and its code is undone', async () => {
  const { dir, s } = await fakeBuild({ regressForever: ['F003'] });
  try {
    assert.equal(s.exit, EXIT.RED);
    const f = byId(dir);
    assert.equal(f.F003.status, 'blocked');
    assert.match(f.F003.reason, /undone/);
    assert.equal(f.F002.status, 'passed');
    assert.equal(f.F004.status, 'passed');
    assert.ok(!exists(dir, 'routes/05-list.mjs'), 'the breaking code is gone');
    assert.match(gitOut(dir, 'log', '--format=%s'), /revert\(F003\): undo its changes, they broke F002/);
  } finally {
    cleanup(path.dirname(dir));
  }
});

test('build: the guard stops builders from touching checks and status, the harness puts them back, and only it marks passed', async () => {
  const { dir, s, calls } = await fakeBuild({ tamper: ['F002'] });
  try {
    assert.equal(s.exit, EXIT.GREEN);
    const t = calls.find((c) => c.feature === 'F002' && c.guard);
    assert.deepEqual(t.guard, { check: 'deny', features: 'deny', bash: 'deny', code: 'allow' });
    // The check was written straight to disk as "process.exit(0)": the harness restored it, failed the try, and said why.
    assert.match(read(dir, '.lightsout/build/acceptance/F002.mjs'), /POST \/api\/notes answers 201/);
    const fix = calls.find((c) => c.stage === 'fix' && c.feature === 'F002');
    assert.match(fix.prompt, /changed files the harness owns \(.*acceptance\/F002\.mjs.*features\.json/);
    assert.equal(byId(dir).F002.tries, 2);
    // The builder marked everything passed in features.json; the harness's own statuses won.
    assert.deepEqual(features(dir).map((f) => f.status), ['passed', 'passed', 'passed', 'passed']);
    const after1 = gitOut(dir, 'log', '--format=%s', '--', '.lightsout/build/acceptance/F002.mjs');
    assert.match(after1, /save uncommitted work/);
  } finally {
    cleanup(path.dirname(dir));
  }
});

test('build: a wrong check is corrected by the tester, review blockers are fixed, and a bad spec answer is repaired', async () => {
  const { dir, s, calls } = await fakeBuild({ badCheck: ['F004'], reviewBlocker: true, specBad: true, textOnly: true });
  try {
    assert.equal(s.exit, EXIT.GREEN);
    assert.deepEqual(steps(calls).slice(0, 2), ['spec', 'spec-fix']);
    assert.ok(steps(calls).includes('review-fix'));
    const st = state(dir);
    assert.equal(st.audits.F004.verdict, 'check-fixed');
    assert.equal(st.reviewed['1'].blockers, 1);
    assert.equal(st.reviewed['1'].fixed, true);
    assert.equal(byId(dir).F004.status, 'passed');
    assert.match(read(dir, '.lightsout/build/acceptance/F004.mjs'), /answers 204/);
    assert.match(read(dir, '.lightsout/build/REPORT.md'), /bad JSON crashes the request/);
  } finally {
    cleanup(path.dirname(dir));
  }
});
