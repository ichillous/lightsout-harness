import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { makeRepo, cleanup, runHookScript, silent, DEMO_FILES, FAKE_CLAUDE } from './helpers.mjs';
import { init } from '../src/init.mjs';
import { restore } from '../src/restore.mjs';
import { run, EXIT } from '../src/run.mjs';
import { buildGraph } from '../harness/hooks/lib/graph.mjs';
import { buildContext } from '../harness/hooks/lib/context.mjs';
import { loadConfig, DEFAULT_CONFIG, estimateTokens } from '../harness/hooks/lib/common.mjs';
import { writeLessons } from '../harness/hooks/lib/lessons.mjs';

const read = (dir, rel) => fs.readFileSync(path.join(dir, rel), 'utf8');
const exists = (dir, rel) => fs.existsSync(path.join(dir, rel));
const gitOut = (dir, ...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();

test('init installs everything, detects checks and host, and is idempotent', () => {
  const dir = makeRepo({ ...DEMO_FILES, 'CLAUDE.md': '# My rules\n\nUse tabs.\n' }, { remote: 'git@github.com:me/demo.git' });
  try {
    const s = init({ cwd: dir, log: silent });
    assert.equal(s.host, 'github');
    assert.deepEqual(s.checks.map((c) => c.cmd), ['npm test']);
    for (const rel of [
      '.claude/settings.json',
      '.claude/lightsout/hooks/guard.mjs',
      '.claude/lightsout/hooks/lib/graph.mjs',
      '.claude/agents/lightsout-architect.md',
      '.claude/agents/lightsout-oracle.md',
      '.claude/skills/lightsout-factory/SKILL.md',
      '.claude/skills/lightsout-ship/SKILL.md',
      '.lightsout/config.json',
      '.lightsout/lessons.md',
      '.lightsout/graph.json'
    ])
      assert.ok(exists(dir, rel), rel);
    assert.ok(read(dir, 'CLAUDE.md').includes('Use tabs.'));
    assert.ok(read(dir, 'CLAUDE.md').includes('lightsout:start'));
    assert.ok(read(dir, '.gitignore').includes('.lightsout/state/'));
    assert.ok(s.modified.includes('CLAUDE.md'));
    assert.ok(s.backupId);
    assert.match(read(dir, '.claude/agents/lightsout-oracle.md'), /^model: fable$/m);

    const again = init({ cwd: dir, log: silent });
    assert.equal(again.created.length, 0);
    assert.equal(again.modified.length, 0);
    assert.equal(again.backupId, null);
  } finally {
    cleanup(dir);
  }
});

test('init keeps the person\'s own config values and refuses broken settings.json', () => {
  const dir = makeRepo(DEMO_FILES);
  try {
    init({ cwd: dir, log: silent });
    const cfgFile = path.join(dir, '.lightsout/config.json');
    const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
    cfg.caps.usd = 3;
    cfg.ship = 'pr';
    fs.writeFileSync(cfgFile, JSON.stringify(cfg));
    init({ cwd: dir, log: silent });
    const after = loadConfig(dir);
    assert.equal(after.caps.usd, 3);
    assert.equal(after.ship, 'pr');

    fs.writeFileSync(path.join(dir, '.claude/settings.json'), '{ not json');
    assert.throws(() => init({ cwd: dir, log: silent }), /not valid JSON/);
  } finally {
    cleanup(dir);
  }
});

test('init --no-fable puts the oracle on Opus; --dry-run writes nothing', () => {
  const dir = makeRepo(DEMO_FILES);
  try {
    const dry = init({ cwd: dir, dryRun: true, log: silent });
    assert.ok(dry.created.length > 5);
    assert.ok(!exists(dir, '.claude'));
    init({ cwd: dir, fable: false, log: silent });
    assert.match(read(dir, '.claude/agents/lightsout-oracle.md'), /^model: opus$/m);
  } finally {
    cleanup(dir);
  }
});

test('restore puts changed files back, removes added files, and keeps grown lessons', () => {
  const dir = makeRepo({ ...DEMO_FILES, 'CLAUDE.md': '# Mine\n' });
  try {
    const s = init({ cwd: dir, log: silent });
    fs.appendFileSync(path.join(dir, '.lightsout/lessons.md'), '\n## L-0001 · 2026-12-18 · tags: src\n- rule: keep me\n');
    const r = restore({ cwd: dir, id: s.backupId, log: silent });
    assert.equal(read(dir, 'CLAUDE.md'), '# Mine\n');
    assert.equal(read(dir, '.gitignore'), '.env\n');
    assert.ok(!exists(dir, '.claude/settings.json'));
    assert.ok(!exists(dir, '.claude/agents/lightsout-builder.md'));
    assert.ok(r.kept.includes('.lightsout/lessons.md'));
    assert.ok(fs.readFileSync(path.join(r.keptDir, '.lightsout/lessons.md'), 'utf8').includes('keep me'));
  } finally {
    cleanup(dir);
  }
});

test('graph skips secrets and .claude, and context stays under the token cap', () => {
  const files = { ...DEMO_FILES, '.env.local': 'TOKEN=x', 'deploy/server.pem': 'x' };
  for (let i = 0; i < 60; i++) files[`src/mod${i}/checkout${i}.js`] = `export function checkoutStep${i}() {}\nexport function retryCheckout${i}() {}\n`;
  const dir = makeRepo(files);
  try {
    init({ cwd: dir, log: silent });
    const g = buildGraph(dir, DEFAULT_CONFIG);
    assert.ok(g.files['src/order.js']);
    assert.ok(!Object.keys(g.files).some((f) => f.startsWith('.claude/') || f.endsWith('.pem')));
    writeLessons(dir, [{ id: 'L-0001', date: '2026-12-18', tags: ['src/payments'], broke: 'double charge', fix: 'idempotency key', rule: 'retries reuse the idempotency key', evidence: 'commit abc', status: 'verified', hits: 0 }]);
    const cfg = loadConfig(dir);
    const ctx = buildContext(dir, 'add a retry to placeOrder and chargeCard', cfg);
    assert.match(ctx, /src\/order\.js: placeOrder/);
    assert.match(ctx, /L-0001/);
    assert.match(ctx, /used by src\/order\.js/);
    cfg.context.tokenCap = 60;
    const small = buildContext(dir, 'retry checkout step for every checkoutStep and retryCheckout', cfg);
    assert.ok(estimateTokens(small) <= 60, `tokens ${estimateTokens(small)}`);
  } finally {
    cleanup(dir);
  }
});

test('hooks: guard denies .env, context hook prints the 4D block, done gate blocks then asks for a lesson', async () => {
  const dir = makeRepo(DEMO_FILES);
  try {
    init({ cwd: dir, log: silent });
    const H = path.join(dir, '.claude/lightsout/hooks');
    const g = await runHookScript(path.join(H, 'guard.mjs'), { tool_name: 'Read', tool_input: { file_path: path.join(dir, '.env') } }, { cwd: dir });
    assert.equal(g.code, 0);
    assert.equal(JSON.parse(g.stdout).hookSpecificOutput.permissionDecision, 'deny');
    const ok = await runHookScript(path.join(H, 'guard.mjs'), { tool_name: 'Bash', tool_input: { command: 'npm test' } }, { cwd: dir });
    assert.equal(ok.stdout, '');

    await runHookScript(path.join(H, 'session-start.mjs'), { session_id: 's1', source: 'startup' }, { cwd: dir });
    const ctx = await runHookScript(path.join(H, 'retrieve-context.mjs'), { session_id: 's1', prompt: 'change placeOrder' }, { cwd: dir });
    assert.match(ctx.stdout, /\[lightsout 4D context\]/);

    // No change since the session started: the gate lets Claude stop.
    const idle = await runHookScript(path.join(H, 'done-gate.mjs'), { session_id: 's1' }, { cwd: dir });
    assert.equal(idle.stdout, '');
    // A change with a red check: blocked.
    fs.writeFileSync(path.join(dir, 'src/new.js'), 'export const x = 1;\n');
    const red = await runHookScript(path.join(H, 'done-gate.mjs'), { session_id: 's1' }, { cwd: dir });
    assert.equal(JSON.parse(red.stdout).decision, 'block');
    assert.match(JSON.parse(red.stdout).reason, /strike 1/);
    // Fixed: the gate asks once for a lesson, then lets it stop.
    fs.writeFileSync(path.join(dir, 'ok.txt'), 'ok');
    const lesson = await runHookScript(path.join(H, 'done-gate.mjs'), { session_id: 's1' }, { cwd: dir });
    assert.match(JSON.parse(lesson.stdout).reason, /save the lesson/);
    const done = await runHookScript(path.join(H, 'done-gate.mjs'), { session_id: 's1' }, { cwd: dir });
    assert.equal(done.stdout, '');
    // During a run the harness owns the checks, so the gate stays quiet.
    fs.rmSync(path.join(dir, 'ok.txt'));
    const inRun = await runHookScript(path.join(H, 'done-gate.mjs'), { session_id: 's2' }, { cwd: dir, env: { LIGHTSOUT_RUN: '1' } });
    assert.equal(inRun.stdout, '');
  } finally {
    cleanup(dir);
  }
});

test('done gate gives up after max strikes and writes a blocker note', async () => {
  const dir = makeRepo(DEMO_FILES);
  try {
    init({ cwd: dir, log: silent });
    const cfgFile = path.join(dir, '.lightsout/config.json');
    const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
    cfg.doneGate.maxStrikes = 2;
    fs.writeFileSync(cfgFile, JSON.stringify(cfg));
    fs.writeFileSync(path.join(dir, 'src/new.js'), 'x');
    const H = path.join(dir, '.claude/lightsout/hooks/done-gate.mjs');
    const r1 = await runHookScript(H, { session_id: 'x' }, { cwd: dir });
    const r2 = await runHookScript(H, { session_id: 'x' }, { cwd: dir });
    assert.match(JSON.parse(r2.stdout).reason, /lightsout-architect/);
    const r3 = await runHookScript(H, { session_id: 'x' }, { cwd: dir });
    assert.equal(JSON.parse(r1.stdout).decision, 'block');
    assert.equal(r3.stdout, '');
    assert.match(read(dir, '.lightsout/blockers.md'), /still failing: test/);
  } finally {
    cleanup(dir);
  }
});

test('hooks fail open: a broken config never blocks', async () => {
  const dir = makeRepo(DEMO_FILES);
  try {
    init({ cwd: dir, log: silent });
    fs.writeFileSync(path.join(dir, '.lightsout/graph.json'), '{broken');
    const r = await runHookScript(path.join(dir, '.claude/lightsout/hooks/retrieve-context.mjs'), { prompt: 'placeOrder' }, { cwd: dir });
    assert.equal(r.code, 0);
    const garbage = await runHookScript(path.join(dir, '.claude/lightsout/hooks/guard.mjs'), 'not an object', { cwd: dir });
    assert.equal(garbage.code, 0);
  } finally {
    cleanup(dir);
  }
});

// ---- the factory loop, with a fake `claude` ----

async function factory(scenario, files = DEMO_FILES, opts = {}) {
  const dir = makeRepo(files);
  process.env.FAKE_SCENARIO = scenario;
  process.env.FAKE_COST = String(opts.cost ?? 0.1);
  const logs = [];
  try {
    const s = await run('make ok.txt exist', { cwd: dir, claudeBin: FAKE_CLAUDE, log: (l) => logs.push(l), ...opts });
    const calls = JSON.parse(fs.readFileSync(path.join(dir, '.lightsout/state/fake-calls.json'), 'utf8'));
    return { dir, s, calls, logs };
  } catch (err) {
    cleanup(dir);
    throw err;
  }
}

test('run: green on the first build, ships, works on a lightsout branch, plans with Opus and builds with Sonnet', async () => {
  const { dir, s, calls } = await factory('green');
  try {
    assert.equal(s.exit, EXIT.GREEN);
    assert.match(s.outcome, /shipped/);
    assert.match(s.branch, /^lightsout\//);
    assert.equal(gitOut(dir, 'rev-parse', '--abbrev-ref', 'HEAD'), s.branch);
    assert.deepEqual(calls.map((c) => c.stage), ['plan', 'build', 'ship']);
    assert.equal(calls[0].args[calls[0].args.indexOf('--model') + 1], 'opus');
    assert.equal(calls[1].args[calls[1].args.indexOf('--model') + 1], 'sonnet');
    assert.ok(calls[1].args.includes('--permission-prompts'));
    const settingsFile = calls[1].args[calls[1].args.indexOf('--settings') + 1];
    assert.match(fs.readFileSync(settingsFile, 'utf8'), /guard\.mjs/);
    assert.ok(calls.every((c) => c.env.LIGHTSOUT_RUN === '1'));
    assert.ok(exists(dir, `.lightsout/runs/${s.id}/report.md`));
    assert.match(gitOut(dir, 'log', '--format=%s'), /set up lightsout-harness/);
    // The dashboard line, live progress, a graph sync at the end of the round and the activity log.
    assert.match(read(dir, `.lightsout/runs/${s.id}/report.md`), /\*\*Dashboard:\*\* run `node \.lightsout\/bin\/lightsout\.mjs dashboard`/);
    const progress = JSON.parse(read(dir, `.lightsout/runs/${s.id}/progress.json`));
    assert.equal(progress.status, 'done');
    assert.equal(progress.exit, 0);
    assert.equal(progress.rounds.length, 3);
    assert.match(read(dir, '.lightsout/state/graph-sync.json'), /"reason": "round 1"/);
    assert.match(read(dir, '.lightsout/state/activity.jsonl'), /"stage":"end"/);
  } finally {
    cleanup(dir);
  }
});

test('run: a red round is fed back, resumed in the same session, then green', async () => {
  const { dir, s, calls } = await factory('fix-on-2');
  try {
    assert.equal(s.exit, EXIT.GREEN);
    assert.deepEqual(calls.map((c) => c.stage), ['plan', 'build', 'build', 'ship']);
    const fix = calls[2].args;
    assert.ok(fix.includes('--resume'));
    assert.equal(s.rounds[1].checks[0].ok, false);
  } finally {
    cleanup(dir);
  }
});

test('run: stops at the round cap with exit 1', async () => {
  const { dir, s } = await factory('never', DEMO_FILES, { rounds: 2 });
  try {
    assert.equal(s.exit, EXIT.RED);
    assert.match(s.outcome, /round cap/);
  } finally {
    cleanup(dir);
  }
});

test('run: stops at the money cap', async () => {
  const { dir, s, calls } = await factory('never', DEMO_FILES, { usd: 0.25, cost: 0.1 });
  try {
    assert.equal(s.exit, EXIT.CAP);
    assert.match(s.outcome, /money cap/);
    assert.ok(calls.length <= 3);
    const budgets = calls.map((c) => Number(c.args[c.args.indexOf('--max-budget-usd') + 1]));
    assert.ok(budgets.every((b, i) => i === 0 || b < budgets[i - 1]));
  } finally {
    cleanup(dir);
  }
});

test('run: stops at the time cap and kills the stuck process', async () => {
  const { dir, s } = await factory('hang', DEMO_FILES, { minutes: 0.05 });
  try {
    assert.equal(s.exit, EXIT.CAP);
    assert.match(s.outcome, /time cap/);
    assert.ok(s.minutes < 1);
  } finally {
    cleanup(dir);
  }
});

test('run: undoes changes to its own rules and fails that round', async () => {
  const { dir, s, calls } = await factory('tamper');
  try {
    assert.equal(s.exit, EXIT.GREEN);
    assert.equal(loadConfig(dir).checks[0].cmd, 'npm test');
    assert.equal(calls.filter((c) => c.stage === 'build').length, 2);
  } finally {
    cleanup(dir);
  }
});

test('run: a skipped test does not count as green', async () => {
  const { dir, s, calls } = await factory('skip');
  try {
    assert.equal(s.exit, EXIT.GREEN);
    assert.equal(calls.filter((c) => c.stage === 'build').length, 2);
  } finally {
    cleanup(dir);
  }
});

test('run: with no checks, adopts the ones the plan proposes', async () => {
  const files = { 'test.js': DEMO_FILES['test.js'], 'README.md': '# empty\n' };
  const { dir, s } = await factory('propose', files);
  try {
    assert.equal(s.exit, EXIT.GREEN);
    assert.equal(loadConfig(dir).checks[0].cmd, 'node test.js');
  } finally {
    cleanup(dir);
  }
});

test('run: refuses a dirty tree, and the secret env never reaches Claude', async () => {
  const dir = makeRepo(DEMO_FILES);
  try {
    fs.writeFileSync(path.join(dir, 'src/order.js'), '// edited\n');
    process.env.FAKE_SCENARIO = 'green';
    const s = await run('x', { cwd: dir, claudeBin: FAKE_CLAUDE, log: silent });
    assert.equal(s.exit, EXIT.SETUP);
    assert.match(s.outcome || '', /uncommitted/);
  } catch (err) {
    assert.match(err.message, /uncommitted/);
  } finally {
    cleanup(dir);
  }
  // Started from inside Claude Code: the fake, like real Claude Code, refuses to start if it inherits CLAUDECODE.
  const prev = { CLAUDECODE: process.env.CLAUDECODE, CLAUDE_PROJECT_DIR: process.env.CLAUDE_PROJECT_DIR };
  process.env.SECRET_TOKEN = 'do-not-leak';
  process.env.CLAUDECODE = '1';
  process.env.CLAUDE_PROJECT_DIR = os.tmpdir();
  try {
    const { dir: d2, s, calls } = await factory('green');
    try {
      assert.equal(s.exit, EXIT.GREEN, s.outcome);
      assert.ok(calls.length && calls.every((c) => c.env.SECRET_TOKEN === null && c.env.CLAUDECODE === null));
    } finally {
      cleanup(d2);
    }
  } finally {
    delete process.env.SECRET_TOKEN;
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('run: restore --run puts you back on the starting branch', async () => {
  const { dir, s } = await factory('green');
  try {
    restore({ cwd: dir, runId: s.id, deleteBranch: true, log: silent });
    assert.equal(gitOut(dir, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
    assert.ok(!exists(dir, 'ok.txt'));
  } finally {
    cleanup(dir);
  }
});

test('run: bad output from Claude does not crash the loop', async () => {
  const { dir, s } = await factory('badjson', DEMO_FILES, { rounds: 1 });
  try {
    assert.equal(s.exit, EXIT.RED);
  } finally {
    cleanup(dir);
  }
});
