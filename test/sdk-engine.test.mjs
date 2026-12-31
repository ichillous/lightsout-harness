// The Agent SDK engine for `run`, driven by a fake SDK module: no network, no API key.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { makeRepo, cleanup, silent, DEMO_FILES, FAKE_CLAUDE, ROOT } from './helpers.mjs';
import { run, EXIT, pickEngine } from '../src/run.mjs';
import { parseArgs, main } from '../src/cli.mjs';
import { init } from '../src/init.mjs';
import { loadConfig, DEFAULT_CONFIG } from '../harness/hooks/lib/common.mjs';
import { parseAgent, harnessAgents, buildSdkOptions, callSdk, loadSdk } from '../src/lib/sdk-engine.mjs';
import * as fakeSdk from './fixtures/fake-sdk.mjs';

const FAKE_SDK_PATH = path.join(ROOT, 'test', 'fixtures', 'fake-sdk.mjs');
const gitOut = (dir, ...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
const AGENTS = ['lightsout-architect', 'lightsout-builder', 'lightsout-lesson-reviewer', 'lightsout-oracle', 'lightsout-reviewer', 'lightsout-scout'];

async function sdkFactory(scenario, files = DEMO_FILES, opts = {}) {
  const dir = makeRepo(files);
  process.env.FAKE_SCENARIO = scenario;
  process.env.FAKE_COST = String(opts.cost ?? 0.1);
  try {
    const s = await run('make ok.txt exist', { cwd: dir, engine: 'sdk', sdkModule: fakeSdk, log: silent, ...opts });
    const calls = JSON.parse(fs.readFileSync(path.join(dir, '.lightsout/state/fake-sdk-calls.json'), 'utf8'));
    return { dir, s, calls };
  } catch (err) {
    cleanup(dir);
    throw err;
  }
}

test('sdk engine: green run keeps the model split, no prompts, hooks, deny rules and subagents', async () => {
  const { dir, s, calls } = await sdkFactory('green');
  try {
    assert.equal(s.exit, EXIT.GREEN);
    assert.equal(s.engine, 'sdk');
    assert.match(s.claude, /Claude Agent SDK 0\.3\.0-fake/);
    assert.match(s.outcome, /shipped/);
    assert.match(s.branch, /^lightsout\//);
    assert.equal(gitOut(dir, 'rev-parse', '--abbrev-ref', 'HEAD'), s.branch);
    assert.deepEqual(calls.map((c) => c.stage), ['plan', 'build', 'ship']);
    assert.deepEqual(calls.map((c) => c.model), ['opus', 'sonnet', 'sonnet']);
    for (const c of calls) {
      assert.equal(c.permissionMode, 'auto');
      assert.equal(c.permissionPrompts, 'none');
      assert.deepEqual(c.systemPrompt, { type: 'preset', preset: 'claude_code' });
      assert.equal(c.env.LIGHTSOUT_RUN, '1');
      assert.equal(c.env.PATH, true);
      // In-process guard: secrets and the factory's own rules are denied, normal work is not.
      assert.deepEqual(c.guard, { env: 'deny', config: 'deny', test: 'allow' });
      assert.deepEqual(Object.keys(c.agents).sort(), AGENTS);
    }
    const agents = calls[0].agents;
    assert.equal(agents['lightsout-architect'].model, 'opus');
    assert.equal(agents['lightsout-builder'].model, 'sonnet');
    assert.equal(agents['lightsout-scout'].model, 'haiku');
    assert.equal(agents['lightsout-oracle'].model, 'fable');
    assert.deepEqual(agents['lightsout-scout'].tools, ['Read', 'Grep', 'Glob', 'Bash']);
    assert.ok(agents['lightsout-oracle'].hasPrompt);
    // The settings file carries the same command hooks and secret-deny rules as the CLI engine.
    const settings = JSON.parse(fs.readFileSync(calls[1].settings, 'utf8'));
    assert.match(JSON.stringify(settings.hooks), /guard\.mjs/);
    assert.match(JSON.stringify(settings.hooks), /done-gate\.mjs/);
    assert.ok(settings.permissions.deny.includes('Read(./.env)'));
    const report = fs.readFileSync(path.join(dir, `.lightsout/runs/${s.id}/report.md`), 'utf8');
    assert.match(report, /Engine:\*\* sdk/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, `.lightsout/runs/${s.id}/summary.json`), 'utf8')).engine, 'sdk');
  } finally {
    cleanup(dir);
  }
});

test('sdk engine: a red round resumes the same session, then green', async () => {
  const { dir, s, calls } = await sdkFactory('fix-on-2');
  try {
    assert.equal(s.exit, EXIT.GREEN);
    assert.deepEqual(calls.map((c) => c.stage), ['plan', 'build', 'build', 'ship']);
    assert.ok(calls[1].sessionId && !calls[1].resume);
    assert.equal(calls[2].resume, calls[1].sessionId);
    assert.equal(calls[3].resume, calls[1].sessionId);
    assert.equal(s.rounds[1].checks[0].ok, false);
  } finally {
    cleanup(dir);
  }
});

test('sdk engine: round cap exits 1, money cap exits 2 with a shrinking budget', async () => {
  const a = await sdkFactory('never', DEMO_FILES, { rounds: 2 });
  try {
    assert.equal(a.s.exit, EXIT.RED);
    assert.match(a.s.outcome, /round cap/);
  } finally {
    cleanup(a.dir);
  }
  const b = await sdkFactory('never', DEMO_FILES, { usd: 0.25, cost: 0.1 });
  try {
    assert.equal(b.s.exit, EXIT.CAP);
    assert.match(b.s.outcome, /money cap/);
    assert.ok(b.calls.length <= 3);
    const budgets = b.calls.map((c) => c.maxBudgetUsd);
    assert.ok(budgets.every((x, i) => i === 0 || x < budgets[i - 1]), budgets.join(','));
  } finally {
    cleanup(b.dir);
  }
});

test('sdk engine: time cap aborts the query and exits 2', async () => {
  // 0.3 min = 18 s: well past the 5 s guard before a round, even on a slow Windows runner where
  // the plan stage took over 4 s, so the build round starts and must be aborted.
  const { dir, s } = await sdkFactory('hang', DEMO_FILES, { minutes: 0.3 });
  try {
    assert.equal(s.exit, EXIT.CAP);
    assert.match(s.outcome, /time cap/);
    assert.ok(s.minutes < 1);
    assert.equal(s.rounds[1].killed, true);
  } finally {
    cleanup(dir);
  }
});

test('sdk engine: tamper is undone, skips fail the round, proposed checks are adopted', async () => {
  const t = await sdkFactory('tamper');
  try {
    assert.equal(t.s.exit, EXIT.GREEN);
    assert.equal(loadConfig(t.dir).checks[0].cmd, 'npm test');
    assert.equal(t.calls.filter((c) => c.stage === 'build').length, 2);
  } finally {
    cleanup(t.dir);
  }
  const k = await sdkFactory('skip');
  try {
    assert.equal(k.s.exit, EXIT.GREEN);
    assert.equal(k.calls.filter((c) => c.stage === 'build').length, 2);
  } finally {
    cleanup(k.dir);
  }
  const p = await sdkFactory('propose', { 'test.js': DEMO_FILES['test.js'], 'README.md': '# empty\n' });
  try {
    assert.equal(p.s.exit, EXIT.GREEN);
    assert.equal(loadConfig(p.dir).checks[0].cmd, 'node test.js');
  } finally {
    cleanup(p.dir);
  }
});

test('sdk engine: error results and thrown errors fail the round without crashing', async () => {
  for (const scenario of ['error', 'throw']) {
    const { dir, s } = await sdkFactory(scenario, DEMO_FILES, { rounds: 1 });
    try {
      assert.equal(s.exit, EXIT.RED, scenario);
      assert.equal(s.rounds[1].ok, false);
    } finally {
      cleanup(dir);
    }
  }
});

test('sdk engine: the secret env and the parent session\'s CLAUDECODE never reach Claude', async () => {
  process.env.SECRET_TOKEN = 'do-not-leak';
  const prevNested = process.env.CLAUDECODE;
  process.env.CLAUDECODE = '1';
  try {
    const { dir, s, calls } = await sdkFactory('green');
    try {
      assert.equal(s.exit, EXIT.GREEN, s.outcome);
      assert.ok(calls.length && calls.every((c) => c.env.SECRET_TOKEN === null && c.env.CLAUDECODE === null));
      for (const f of fs.readdirSync(path.join(dir, '.lightsout/runs'), { recursive: true })) {
        const abs = path.join(dir, '.lightsout/runs', String(f));
        if (fs.statSync(abs).isFile()) assert.ok(!fs.readFileSync(abs, 'utf8').includes('do-not-leak'), String(f));
      }
    } finally {
      cleanup(dir);
    }
  } finally {
    delete process.env.SECRET_TOKEN;
    if (prevNested === undefined) delete process.env.CLAUDECODE;
    else process.env.CLAUDECODE = prevNested;
  }
});

test('engine choice: flag, config key, auto fallback, and a clear error when the SDK is missing', async () => {
  assert.equal((await pickEngine({ requested: 'cli', opts: { sdkModule: fakeSdk } })).name, 'cli');
  assert.equal((await pickEngine({ requested: 'auto', opts: { sdkModule: fakeSdk } })).name, 'sdk');
  assert.equal((await pickEngine({ requested: undefined, opts: { sdkModule: FAKE_SDK_PATH } })).name, 'sdk');
  // A named claude binary keeps auto on the CLI engine.
  assert.equal((await pickEngine({ requested: 'auto', opts: { claudeBin: FAKE_CLAUDE } })).name, 'cli');
  // A module with no query() does not count as the SDK.
  assert.equal((await pickEngine({ requested: 'auto', opts: { sdkModule: {} } })).name, 'cli');
  await assert.rejects(pickEngine({ requested: 'sdk', opts: { sdkModule: {} } }), (err) => err.exit === EXIT.SETUP && /npm install @anthropic-ai\/claude-agent-sdk/.test(err.message));
  await assert.rejects(pickEngine({ requested: 'bogus' }), (err) => err.exit === EXIT.SETUP);
  assert.equal(DEFAULT_CONFIG.engine, 'auto');
  assert.equal(await loadSdk({ override: { notQuery: 1 } }), null);
  assert.equal(parseArgs(['run', 'x', '--engine', 'sdk']).flags.engine, 'sdk');
  const errors = [];
  const orig = console.error;
  console.error = (m) => errors.push(m);
  try {
    assert.equal(await main(['run', 'x', '--engine', 'bogus']), EXIT.SETUP);
  } finally {
    console.error = orig;
  }
  assert.match(errors.join('\n'), /--engine must be one of/);

  // "engine": "cli" in the config wins over an installed SDK.
  const files = { ...DEMO_FILES, '.lightsout/config.json': JSON.stringify({ engine: 'cli', checks: [{ name: 'test', cmd: 'npm test' }] }) };
  const dir = makeRepo(files);
  process.env.FAKE_SCENARIO = 'green';
  try {
    const s = await run('make ok.txt exist', { cwd: dir, sdkModule: fakeSdk, claudeBin: FAKE_CLAUDE, log: silent });
    assert.equal(s.engine, 'cli');
    assert.ok(fs.existsSync(path.join(dir, '.lightsout/state/fake-calls.json')));
    assert.ok(!fs.existsSync(path.join(dir, '.lightsout/state/fake-sdk-calls.json')));
  } finally {
    cleanup(dir);
  }
});

test('subagents: frontmatter parses, --no-fable puts the oracle on Opus', () => {
  const a = parseAgent('---\nname: x\ndescription: does x\ntools: Read, Bash\nmodel: haiku\n---\n\nBody here.\n');
  assert.deepEqual(a, { name: 'x', def: { description: 'does x', prompt: 'Body here.', tools: ['Read', 'Bash'], model: 'haiku' } });
  assert.equal(parseAgent('no frontmatter'), null);
  assert.equal(parseAgent('---\r\nname: y\r\ndescription: d\r\n---\r\nB\r\n').def.prompt, 'B');

  // No repo copy: the package's own agents, oracle following the config.
  const pkg = harnessAgents(null, { models: { oracle: 'opus' } });
  assert.deepEqual(Object.keys(pkg).sort(), AGENTS);
  assert.equal(pkg['lightsout-oracle'].model, 'opus');

  const dir = makeRepo(DEMO_FILES);
  try {
    init({ cwd: dir, fable: false, log: silent });
    const agents = harnessAgents(dir, loadConfig(dir));
    assert.equal(agents['lightsout-oracle'].model, 'opus');
    assert.equal(agents['lightsout-architect'].model, 'opus');
  } finally {
    cleanup(dir);
  }
});

test('buildSdkOptions: bypassPermissions sets the SDK safety flag; budget never below a cent', async () => {
  const base = { root: '/r', cfg: DEFAULT_CONFIG, model: 'sonnet', settingsFile: '/r/s.json', env: {}, budgetUsd: -1, agents: {} };
  const o = buildSdkOptions({ ...base, permissionMode: 'bypassPermissions', resume: 'abc', sessionId: 'abc' });
  assert.equal(o.allowDangerouslySkipPermissions, true);
  assert.equal(o.maxBudgetUsd, 0.01);
  assert.equal(o.resume, 'abc');
  assert.equal(o.sessionId, undefined);
  const p = buildSdkOptions({ ...base, permissionMode: 'auto', sessionId: 'def', budgetUsd: 3.456 });
  assert.equal(p.allowDangerouslySkipPermissions, undefined);
  assert.equal(p.sessionId, 'def');
  assert.equal(p.maxBudgetUsd, 3.46);
  assert.equal(p.permissionPrompts, 'none');

  // A stream that ends with no result is not a success.
  const empty = await callSdk({ sdk: { query: async function* () {} }, prompt: 'x', options: {}, timeoutMs: 5000 });
  assert.equal(empty.ok, false);
  assert.equal(empty.result, null);
});
