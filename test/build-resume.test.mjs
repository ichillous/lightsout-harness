// `lightsout-harness build`: caps, Ctrl-C, crashes and resume; existing repos; adding to a finished
// app; and the CLI engine. Scripted fake Claude only: real Claude is never called here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { build, stopBuiltApp } from '../src/build.mjs';
import { EXIT } from '../src/run.mjs';
import { readCalls } from './fixtures/fake-build.mjs';
import { lightsoutPrefix } from '../src/lib/launcher.mjs';
import { makeRepo, cleanup, ROOT } from './helpers.mjs';
import { gitOut, read, exists, features, byId, state, steps, newDir, fakeBuild } from './build-helpers.mjs';

test('build: a cap stops cleanly with a plain next step, and --resume carries on to the end', async () => {
  const dir = newDir();
  try {
    const first = await fakeBuild({}, { dir, sessions: 5 });
    assert.equal(first.s.exit, EXIT.CAP);
    assert.match(first.s.outcome, /stopped at feature 3 of 4: the session cap \(5 sessions\) was reached/);
    // Typed from another folder, the next step names the build folder, with a command that works without npm.
    assert.ok(first.logs.includes(`Run \`${lightsoutPrefix()} build --resume --dir "${first.dir}"\` to carry on.`), first.logs.join('\n'));
    assert.ok(first.logs.some((l) => /--usd 300/.test(l)));
    assert.equal(state(first.dir).stopped.reason, 'the session cap (5 sessions) was reached');
    assert.deepEqual(features(first.dir).map((f) => f.status), ['passed', 'passed', 'pending', 'pending']);
    const second = await fakeBuild({}, { dir: first.dir, request: '', resume: true });
    assert.equal(second.s.exit, EXIT.GREEN, second.logs.join('\n'));
    assert.ok(second.logs.some((l) => /Carrying on with the build/.test(l)));
    assert.deepEqual(steps(second.calls).slice(5), ['review', 'build F003', 'build F004', 'review']);
    assert.equal(state(first.dir).totals.sessions, 9);
  } finally {
    cleanup(path.dirname(dir));
  }
});

test('build: the money cap stops it too, between sessions', async () => {
  const { dir, s } = await fakeBuild({ cost: 1 }, { usd: 2.5 });
  try {
    assert.equal(s.exit, EXIT.CAP);
    assert.match(s.outcome, /money cap \(\$2\.5\)/);
    assert.equal(state(dir).totals.sessions, 3);
  } finally {
    cleanup(path.dirname(dir));
  }
});

test('build: Ctrl-C mid-session saves state, and the next build picks up the same feature', async () => {
  const dir = newDir();
  const ctl = new AbortController();
  const timer = setInterval(() => {
    const calls = fs.existsSync(path.join(dir, '.lightsout/state/fake-build-calls.json')) ? readCalls(dir) : [];
    if (calls.some((c) => c.feature === 'F002')) ctl.abort();
  }, 50);
  try {
    const first = await fakeBuild({ hang: ['F002'] }, { dir, signal: ctl.signal });
    clearInterval(timer);
    assert.equal(first.s.exit, EXIT.CAP);
    assert.match(first.s.outcome, /stopped at feature 2 of 4: you pressed Ctrl-C/);
    assert.equal(byId(dir).F002.status, 'building');
    assert.equal(state(dir).current.feature, 'F002');
    assert.ok(!exists(dir, '.lightsout/state/run.lock'), 'the lock is released');
    const second = await fakeBuild({ hang: ['F002'] }, { dir, request: '' });
    assert.equal(second.s.exit, EXIT.GREEN, second.logs.join('\n'));
    assert.equal(second.calls.filter((c) => c.feature === 'F002' && c.role === 'builder').length, 2);
  } finally {
    clearInterval(timer);
    cleanup(path.dirname(dir));
  }
});

test('build: after a crash it saves leftover work, re-checks what passed, and rebuilds what broke', async () => {
  const dir = newDir();
  try {
    const first = await fakeBuild({}, { dir, sessions: 6 });
    assert.equal(first.s.exit, EXIT.CAP);
    // Simulate a crash in F003's session: a stale lock from a dead process, F003 mid-build,
    // uncommitted work, and F001's route broken on disk.
    const dead = spawnSync(process.execPath, ['-e', '0']).pid;
    fs.writeFileSync(path.join(dir, '.lightsout/state/run.lock'), JSON.stringify({ pid: dead, id: 'x' }));
    const st = state(dir);
    st.phase = 'build';
    st.current = { feature: 'F003', stage: 'build' };
    fs.writeFileSync(path.join(dir, '.lightsout/build/state.json'), JSON.stringify(st));
    const fj = JSON.parse(read(dir, '.lightsout/build/features.json'));
    fj.features.find((f) => f.id === 'F003').status = 'building';
    fs.writeFileSync(path.join(dir, '.lightsout/build/features.json'), JSON.stringify(fj));
    fs.writeFileSync(path.join(dir, 'half-done.txt'), 'work in progress\n');
    fs.writeFileSync(path.join(dir, 'routes/00-health.mjs'), "export default (req, res) => { if (req.url === '/health') { res.end('ok'); return true; } };\n");
    const second = await fakeBuild({}, { dir, request: '' });
    assert.equal(second.s.exit, EXIT.GREEN, second.logs.join('\n'));
    assert.ok(second.logs.some((l) => /Saved the work an interrupted session left behind/.test(l)));
    assert.ok(second.logs.some((l) => /stopped passing while the build was stopped; rebuilding: F001/.test(l)));
    assert.match(gitOut(dir, 'log', '--format=%s'), /save work left by an interrupted build session/);
    assert.ok(steps(second.calls).slice(6).includes('build F001'), 'F001 is rebuilt');
    assert.deepEqual(features(dir).map((f) => f.status), ['passed', 'passed', 'passed', 'passed']);
  } finally {
    cleanup(path.dirname(dir));
  }
});

test('build: in an existing repo it works on a branch, refuses a dirty tree, and ships when there is a remote', async () => {
  const dir = makeRepo({ 'README.md': '# shop\n', 'notes.txt': 'x\n' }, { remote: 'https://github.com/example/shop.git' });
  try {
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'changed\n');
    await assert.rejects(fakeBuild({}, { dir }), (err) => err.exit === EXIT.SETUP && /uncommitted changes \(notes\.txt\)/.test(err.message));
    execFileSync('git', ['checkout', '--', 'notes.txt'], { cwd: dir });
    const { s, calls } = await fakeBuild({}, { dir });
    assert.equal(s.exit, EXIT.GREEN);
    assert.match(s.branch, /^lightsout\/build-/);
    assert.equal(gitOut(dir, 'rev-parse', '--abbrev-ref', 'HEAD'), s.branch);
    assert.equal(calls[calls.length - 1].stage, 'ship');
  } finally {
    cleanup(dir);
  }
});

test('build: a new paragraph in a finished folder adds features and keeps the old ones passing', async () => {
  const dir = newDir();
  try {
    await fakeBuild({}, { dir });
    const { s, calls } = await fakeBuild({}, { dir, request: 'also show how many notes there are' });
    assert.equal(s.exit, EXIT.GREEN);
    const f = byId(dir);
    assert.deepEqual(Object.keys(f), ['F001', 'F002', 'F003', 'F004', 'F005']);
    assert.equal(f.F005.status, 'passed');
    assert.equal(f.F005.milestone, 3);
    const later = steps(calls).slice(9);
    assert.deepEqual(later, ['spec', 'acceptance', 'build F005', 'review']);
    assert.match(calls[9].prompt, /ADDS to it/);
    assert.match(read(dir, '.lightsout/build/REPORT.md'), /Added later: also show how many notes/);
  } finally {
    cleanup(path.dirname(dir));
  }
});

test('build on the CLI engine: claude -p with structured output, and the guard runs as the command hook', async () => {
  const dir = newDir();
  const prev = process.env.FAKE_BUILD;
  process.env.FAKE_BUILD = JSON.stringify({ tamper: ['F002'] });
  try {
    const logs = [];
    const s = await build('a notes app', { dir, engine: 'cli', claudeBin: `node "${path.join(ROOT, 'test', 'fixtures', 'fake-build-claude.mjs')}"`, start: false, log: (l) => logs.push(l) });
    assert.equal(s.exit, EXIT.GREEN, logs.join('\n'));
    assert.equal(s.engine, 'cli');
    const calls = readCalls(s.root);
    assert.equal(calls[0].structured, process.platform !== 'win32');
    assert.deepEqual(calls[1].guard, { app: 'deny', check: 'allow' });
    assert.deepEqual(calls.find((c) => c.feature === 'F002' && c.guard).guard, { check: 'deny', features: 'deny', bash: 'deny', code: 'allow' });
    assert.equal(byId(s.root).F002.tries, 2);
  } finally {
    if (prev === undefined) delete process.env.FAKE_BUILD;
    else process.env.FAKE_BUILD = prev;
    cleanup(path.dirname(dir));
  }
});

test('build: in a finished folder with no new request, build starts the app again; --stop stops it', async () => {
  const { dir } = await fakeBuild({});
  try {
    const logs = [];
    const s = await build('', { cwd: dir, log: (l) => logs.push(l), engine: 'sdk', sdkModule: (await import('./fixtures/fake-build.mjs')).fakeBuildSdk({}) });
    assert.equal(s.exit, EXIT.GREEN);
    assert.ok(s.url, logs.join('\n'));
    assert.equal(readCalls(dir).length, 9, 'no new Claude sessions');
    // Typed in the build folder, the next step uses the folder's own launcher.
    assert.ok(logs.includes('To stop it, type: node .lightsout/bin/lightsout.mjs build --stop'), logs.join('\n'));
    const out = [];
    await build('', { dir, stop: true, log: (l) => out.push(l) });
    assert.deepEqual(out, ['Stopped the app.']);
  } finally {
    stopBuiltApp({ dir, log: () => {} });
    cleanup(path.dirname(dir));
  }
});

test('build: started from inside Claude Code, on both engines, no child session inherits the parent session', async () => {
  // The fakes, like real Claude Code, refuse to start when they inherit CLAUDECODE.
  const prev = { CLAUDECODE: process.env.CLAUDECODE, CLAUDE_PROJECT_DIR: process.env.CLAUDE_PROJECT_DIR, FAKE_BUILD: process.env.FAKE_BUILD };
  process.env.CLAUDECODE = '1';
  process.env.CLAUDE_PROJECT_DIR = path.dirname(ROOT);
  const dirs = [];
  try {
    const sdk = await fakeBuild({});
    dirs.push(sdk.dir);
    assert.equal(sdk.s.exit, EXIT.GREEN, sdk.logs.join('\n'));
    assert.ok(sdk.calls.length > 3 && sdk.calls.every((c) => c.nested === null && c.project === null));
    const dir = newDir();
    dirs.push(dir);
    process.env.FAKE_BUILD = '{}';
    const logs = [];
    const cli = await build('a notes app', { dir, engine: 'cli', claudeBin: `node "${path.join(ROOT, 'test', 'fixtures', 'fake-build-claude.mjs')}"`, start: false, log: (l) => logs.push(l) });
    assert.equal(cli.exit, EXIT.GREEN, logs.join('\n'));
    assert.ok(readCalls(cli.root).every((c) => c.nested === null && c.project === null));
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    for (const d of dirs) cleanup(path.dirname(d));
  }
});

test('build: with no --blueprint it uses the one the request clearly fits, says so, and keeps it on --resume', async () => {
  const request = 'a booking site for a barbershop with three barbers, online booking and reviews';
  const dir = newDir();
  const other = newDir();
  try {
    const first = await fakeBuild({}, { dir, request, sessions: 3 });
    assert.equal(first.s.exit, EXIT.CAP, first.logs.join('\n'));
    assert.ok(first.logs.some((l) => /^Using the marketplace blueprint, because the request says "booking", "barbershop", "reviews"\. To build without it, add --blueprint none\.$/.test(l)), first.logs.join('\n'));
    assert.equal(state(first.dir).blueprint, 'marketplace');
    assert.match(first.calls[0].prompt, /\.claude\/lightsout\/blueprints\/marketplace\/SKILL\.md/);
    const second = await fakeBuild({}, { dir: first.dir, request: '', resume: true });
    assert.equal(second.s.exit, EXIT.GREEN, second.logs.join('\n'));
    assert.ok(!second.logs.some((l) => /^Using the/.test(l)), 'said once, at the start');
    const builder = second.calls.slice(first.calls.length).find((c) => c.role === 'builder');
    assert.match(builder.prompt, /blueprints\/marketplace\/SKILL\.md/);

    // --blueprint none: from zero, and nothing is picked.
    const none = await fakeBuild({}, { dir: other, request, blueprint: 'none' });
    assert.equal(none.s.exit, EXIT.GREEN, none.logs.join('\n'));
    assert.ok(!none.logs.some((l) => /blueprint/i.test(l)));
    assert.equal(state(none.dir).blueprint, null);
    assert.doesNotMatch(none.calls[0].prompt, /blueprints\//);
  } finally {
    cleanup(path.dirname(dir));
    cleanup(path.dirname(other));
  }
});
