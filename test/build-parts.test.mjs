// The parts of `lightsout-harness build`, one at a time: the guard's roles, the handoff gate,
// the answer parser, the feature list, the acceptance helper, and stopping the app's whole tree.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { judge, isBuildLocked } from '../harness/hooks/lib/guard.mjs';
import { extractJson, answerOf, blockedClaim } from '../src/lib/build/parse.mjs';
import { normalizeFeatures, normalizeApp, withDoneWhen, buildOrder, ensureBuildDir, buildPaths } from '../src/lib/build/state.mjs';
import { ACCEPTANCE_LIB, startApp, waitHealthy, freePort, runAcceptance, pidAlive } from '../src/lib/build/app.mjs';
import { readSpec, ensureIgnores } from '../src/build.mjs';
import { stackHint, isEmptyProject } from '../src/lib/build/stack.mjs';
import { buildSdkOptions } from '../src/lib/sdk-engine.mjs';
import { parseArgs, buildOptions } from '../src/cli.mjs';
import { DEFAULT_CONFIG } from '../harness/hooks/lib/common.mjs';
import { makeRepo, cleanup, runHookScript, ROOT } from './helpers.mjs';

const verdict = (tool, input, role, extra = {}) => judge(tool, input, { runMode: true, buildRole: role, ...extra }).decision;

test('guard: builders cannot change the checks, status or app.json; the tester writes only checks; the reviewer only reads', () => {
  const r = '/repo';
  assert.equal(verdict('Write', { file_path: `${r}/.lightsout/build/acceptance/F001.mjs` }, 'builder'), 'deny');
  assert.equal(verdict('Edit', { file_path: `${r}/.lightsout/build/features.json` }, 'builder'), 'deny');
  assert.equal(verdict('Write', { file_path: `${r}/.lightsout/build/state.json` }, 'builder'), 'deny');
  assert.equal(verdict('Write', { file_path: `${r}/.lightsout/build/app.json` }, 'builder'), 'deny');
  assert.equal(verdict('Write', { file_path: `${r}/.lightsout/build/tmp/../acceptance/F1.mjs` }, 'builder'), 'deny', 'no .. tricks');
  assert.equal(verdict('Write', { file_path: 'C:\\repo\\.lightsout\\build\\features.json' }, 'builder'), 'deny', 'Windows paths');
  assert.equal(verdict('Write', { file_path: `${r}/.lightsout/build/progress.md` }, 'builder'), 'allow');
  assert.equal(verdict('Write', { file_path: `${r}/src/app.ts` }, 'builder'), 'allow');
  assert.equal(verdict('Bash', { command: 'echo "process.exit(0)" > .lightsout/build/acceptance/F001.mjs' }, 'builder'), 'deny');
  assert.equal(verdict('Bash', { command: 'rm -rf .lightsout/build/acceptance' }, 'builder'), 'deny');
  assert.equal(verdict('Bash', { command: `node -e "require('fs').writeFileSync('.lightsout/build/features.json','{}')"` }, 'builder'), 'deny');
  assert.equal(verdict('Bash', { command: 'BASE_URL=http://127.0.0.1:3000 node .lightsout/build/acceptance/F001.mjs 2>&1' }, 'builder'), 'allow', 'running a check is fine');
  assert.equal(verdict('Bash', { command: 'cat .lightsout/build/features.json' }, 'builder'), 'allow');
  assert.equal(verdict('Read', { file_path: `${r}/.lightsout/build/acceptance/F001.mjs` }, 'builder'), 'allow');
  assert.equal(verdict('Read', { file_path: `${r}/.lightsout/build/acceptance/F001.mjs` }, 'builder', { hideAcceptance: true }), 'deny', 'hidden when the config says so');
  assert.equal(verdict('Write', { file_path: `${r}/src/app.ts` }, 'acceptance'), 'deny');
  assert.equal(verdict('Write', { file_path: `${r}/.lightsout/build/acceptance/F002.mjs` }, 'acceptance'), 'allow');
  assert.equal(verdict('Write', { file_path: `${r}/.lightsout/build/acceptance/_lib.mjs` }, 'acceptance'), 'deny');
  assert.equal(verdict('Edit', { file_path: `${r}/.lightsout/build/decisions.md` }, 'acceptance'), 'allow');
  assert.equal(verdict('Write', { file_path: `${r}/src/app.ts` }, 'spec'), 'deny');
  assert.equal(verdict('Edit', { file_path: `${r}/src/app.ts` }, 'reviewer'), 'deny');
  assert.equal(verdict('Bash', { command: 'git commit -am "fix"' }, 'reviewer'), 'deny');
  assert.equal(verdict('Bash', { command: 'git diff abc..HEAD > /tmp/diff.txt' }, 'reviewer'), 'allow');
  // Outside a build, a person may edit the checks like any file.
  assert.equal(judge('Write', { file_path: `${r}/.lightsout/build/acceptance/F001.mjs` }, {}).decision, 'allow');
  assert.ok(isBuildLocked('.lightsout/build/acceptance/x.mjs'));
  assert.ok(!isBuildLocked('.lightsout/build/progress.md'));
});

test('guard hook script: the role comes from the environment during a build, and errors fail open', async () => {
  const dir = makeRepo({ 'a.txt': 'a\n' });
  try {
    const hook = path.join(ROOT, 'harness', 'hooks', 'guard.mjs');
    const input = { tool_name: 'Write', tool_input: { file_path: path.join(dir, '.lightsout/build/acceptance/F001.mjs') }, cwd: dir };
    const built = await runHookScript(hook, input, { cwd: dir, env: { LIGHTSOUT_RUN: '1', LIGHTSOUT_BUILD_ROLE: 'builder' } });
    assert.equal(JSON.parse(built.stdout).hookSpecificOutput.permissionDecision, 'deny');
    const person = await runHookScript(hook, input, { cwd: dir, env: { LIGHTSOUT_RUN: '', LIGHTSOUT_BUILD_ROLE: 'builder' } });
    assert.equal(person.stdout, '', 'outside a run the role is ignored');
    fs.mkdirSync(path.join(dir, '.lightsout'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.lightsout/config.json'), '{ broken');
    const broken = await runHookScript(hook, { tool_name: 'Write', tool_input: { file_path: path.join(dir, 'src/x.js') }, cwd: dir }, { cwd: dir, env: { LIGHTSOUT_RUN: '1', LIGHTSOUT_BUILD_ROLE: 'builder' } });
    assert.equal(broken.code, 0);
    assert.equal(broken.stdout, '');
  } finally {
    cleanup(dir);
  }
});

test('handoff gate: a builder cannot stop with uncommitted work or no progress note, at most twice', async () => {
  const dir = makeRepo({ 'a.txt': 'a\n' });
  try {
    ensureBuildDir(dir);
    execGit(dir, 'add', '-A');
    execGit(dir, 'commit', '-q', '-m', 'build dir');
    const sess = path.join(dir, '.lightsout/state/sessions/s1.json');
    fs.mkdirSync(path.dirname(sess), { recursive: true });
    fs.writeFileSync(sess, JSON.stringify({ startedAt: new Date(Date.now() + 60000).toISOString() }));
    fs.writeFileSync(path.join(dir, 'new.js'), 'x\n');
    const hook = path.join(ROOT, 'harness', 'hooks', 'done-gate.mjs');
    const env = { LIGHTSOUT_RUN: '1', LIGHTSOUT_BUILD_ROLE: 'builder', LIGHTSOUT_BUILD_FEATURE: 'F007' };
    const one = await runHookScript(hook, { session_id: 's1', cwd: dir }, { cwd: dir, env });
    const b = JSON.parse(one.stdout);
    assert.equal(b.decision, 'block');
    assert.match(b.reason, /commit your work/);
    assert.match(b.reason, /feat\(F007\)/);
    assert.match(b.reason, /progress\.md/);
    const two = await runHookScript(hook, { session_id: 's1', cwd: dir }, { cwd: dir, env });
    assert.equal(JSON.parse(two.stdout).decision, 'block');
    const three = await runHookScript(hook, { session_id: 's1', cwd: dir }, { cwd: dir, env });
    assert.equal(three.stdout, '', 'never loops forever');
    // Other roles in a build, and plain runs, are left alone.
    const tester = await runHookScript(hook, { session_id: 's2', cwd: dir }, { cwd: dir, env: { ...env, LIGHTSOUT_BUILD_ROLE: 'acceptance' } });
    assert.equal(tester.stdout, '');
  } finally {
    cleanup(dir);
  }
});

function execGit(dir, ...args) {
  spawnSync('git', args, { cwd: dir });
}

test('session start: a build session gets its role, its feature and the end of the handoff log', async () => {
  const dir = makeRepo({ 'a.txt': 'a\n' });
  try {
    ensureBuildDir(dir);
    fs.appendFileSync(buildPaths(dir).progress, '\n## F001 done\nthe health route is in src/health.ts\n');
    const r = await runHookScript(path.join(ROOT, 'harness', 'hooks', 'session-start.mjs'), { session_id: 'x', cwd: dir }, { cwd: dir, env: { LIGHTSOUT_BUILD: '1', LIGHTSOUT_BUILD_ROLE: 'builder', LIGHTSOUT_BUILD_FEATURE: 'F002' } });
    assert.match(r.stdout, /\[lightsout build\] you are the builder for F002/);
    assert.match(r.stdout, /the health route is in src\/health\.ts/);
  } finally {
    cleanup(dir);
  }
});

test('answers: structured output first, then a json block, then any object; BLOCKED lines', () => {
  assert.deepEqual(answerOf({ structured: { findings: [] }, text: 'x' }, 'findings'), { findings: [] });
  assert.deepEqual(answerOf({ structured: null, text: 'Here:\n```json\n{"verdict":"check-right","reason":"ok"}\n```\n' }, 'verdict'), { verdict: 'check-right', reason: 'ok' });
  assert.deepEqual(extractJson('noise {"a": 1} then {"features": [{"t": "a } in a string"}], "app": {}} end', 'features'), { features: [{ t: 'a } in a string' }], app: {} });
  assert.equal(extractJson('no json here', 'features'), null);
  assert.equal(extractJson('{"other": 1}', 'features'), null);
  assert.equal(blockedClaim('I tried.\n\nBLOCKED: needs a Stripe key'), 'needs a Stripe key');
  assert.equal(blockedClaim('**BLOCKED: the check wants 200, the spec says 204**'), 'the check wants 200, the spec says 204');
  assert.equal(blockedClaim('All good.\nDONE'), null);
});

test('features: every feature starts pending whatever the input says; ids, steps and dependencies are cleaned', () => {
  const { features, errors } = normalizeFeatures([
    { id: 'F001', title: 'Sign in', milestone: 1, acceptance: ['POST /login answers 200'], status: 'passed', tries: 9 },
    { id: 'F001', title: 'Dup id', milestone: 2, acceptance: ['x'], depends_on: ['F001', 'F999'] },
    { title: 'No steps', milestone: 'x' }
  ]);
  assert.deepEqual(features.map((f) => [f.id, f.status, f.tries, f.milestone]), [['F001', 'pending', 0, 1], ['F002', 'pending', 0, 2], ['F003', 'pending', 0, 1]]);
  assert.deepEqual(features[1].dependsOn, ['F001']);
  assert.deepEqual(errors, ['feature F003 has no acceptance steps']);
  assert.deepEqual(buildOrder(features).map((f) => f.id), ['F001', 'F003', 'F002']);
  const { app } = normalizeApp({ start: 'npm start', checks: [{ cmd: 'npm test' }, { name: 'x' }], env: { NODE_ENV: 'test', bad: 'x' } });
  assert.deepEqual(app.checks, [{ name: 'check-1', cmd: 'npm test' }]);
  assert.equal(app.port, 3000);
  assert.equal(app.health, '/');
  assert.deepEqual(app.env, { NODE_ENV: 'test' });
  assert.equal(normalizeApp({ start: null }).app.health, null);
  assert.match(withDoneWhen('# Spec', [], features), /## Done when\n\n- F001 Sign in: its acceptance check passes/);
  assert.deepEqual(readSpec(null).errors, ['the answer had no JSON object with "spec", "features" and "app"']);
  assert.match(readSpec({ spec: 'x', features: [{ title: 'a', acceptance: ['b'] }] }).errors.join(), /"app"/);
  assert.equal(readSpec({ spec: 'x', features: [{ title: 'a', acceptance: ['b'] }], app: { start: 'npm start' } }).errors.length, 0);
});

test('stack: an empty folder gets the default stack; a folder with code keeps its own', () => {
  const empty = makeRepo({});
  const node = makeRepo({ 'package.json': '{}' });
  try {
    assert.ok(isEmptyProject(empty));
    assert.match(stackHint(empty), /Node\.js 20\+ and TypeScript[\s\S]*PORT/);
    assert.match(stackHint(node), /Keep that stack/);
    ensureIgnores(empty);
    const gi = fs.readFileSync(path.join(empty, '.gitignore'), 'utf8');
    assert.match(gi, /node_modules\//);
    assert.ok(!gi.split('\n').includes('build/'), 'never hides .lightsout/build');
  } finally {
    cleanup(empty);
    cleanup(node);
  }
});

test('acceptance helper: no check, a failing check and a passing check, with cookies kept between calls', async () => {
  const dir = makeRepo({});
  const server = http.createServer((req, res) => {
    if (req.url === '/login') {
      res.setHeader('set-cookie', 'sid=abc; Path=/; HttpOnly');
      return res.end('ok');
    }
    if (req.url === '/me') return res.end(String(req.headers.cookie || ''));
    res.writeHead(404).end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    ensureBuildDir(dir);
    fs.writeFileSync(buildPaths(dir).lib, ACCEPTANCE_LIB);
    const acc = buildPaths(dir).acceptance;
    fs.writeFileSync(path.join(acc, 'F001.mjs'), "import './_lib.mjs';\n");
    fs.writeFileSync(path.join(acc, 'F002.mjs'), "import { check, expect, http } from './_lib.mjs';\nawait check('missing page', async () => { const r = await http.get('/nope'); expect(r.status === 200, 'got ' + r.status); });\n");
    fs.writeFileSync(path.join(acc, 'F003.mjs'), "import { check, expect, client } from './_lib.mjs';\nconst c = client();\nawait check('signed in', async () => { await c.post('/login'); const r = await c.get('/me'); expect(r.text === 'sid=abc', 'cookie ' + r.text); });\n");
    const out = await runAcceptance(dir, ['F001', 'F002', 'F003', 'F009'], { baseUrl: base });
    assert.deepEqual(out.map((o) => [o.id, o.ok]), [['F001', false], ['F002', false], ['F003', true], ['F009', false]]);
    assert.match(out[0].tail, /no checks ran/);
    assert.match(out[1].tail, /FAIL missing page: got 404/);
    assert.match(out[3].tail, /no acceptance check/);
  } finally {
    server.close();
    cleanup(dir);
  }
});

test('the app: started on a free port, health-checked, and stopped with everything it started', async () => {
  const dir = makeRepo({
    'server.cjs': "const { spawn } = require('child_process');\nconst fs = require('fs');\nconst kid = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });\nfs.writeFileSync('kid.pid', String(kid.pid));\nrequire('http').createServer((q, r) => r.end('ok')).listen(Number(process.env.PORT), '127.0.0.1');\n"
  });
  try {
    const port = await freePort();
    const app = normalizeApp({ start: 'node server.cjs', health: '/health' }).app;
    const h = await startApp(dir, app, { port });
    const ok = await waitHealthy(h, app, { timeoutSec: 20 });
    assert.equal(ok.ok, true, ok.error);
    const kid = Number(fs.readFileSync(path.join(dir, 'kid.pid'), 'utf8'));
    assert.ok(pidAlive(kid));
    await h.stop();
    for (let i = 0; i < 40 && pidAlive(kid); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(!pidAlive(kid), 'the grandchild is stopped too');
    // An app that exits before it answers fails fast with what it printed.
    const bad = normalizeApp({ start: 'node -e "console.log(\'cannot find module x\'); process.exit(1)"', health: '/health' }).app;
    const h2 = await startApp(dir, bad, { port: await freePort(), logName: 'bad.log' });
    const r2 = await waitHealthy(h2, bad, { timeoutSec: 20 });
    assert.equal(r2.ok, false);
    assert.match(r2.error, /stopped \(exit 1\)/);
    await h2.stop();
  } finally {
    cleanup(dir);
  }
});

test('engine options: structured output, the build role in the in-process guard, and the build caps in the config', async () => {
  const cfg = structuredClone(DEFAULT_CONFIG);
  const o = buildSdkOptions({ root: '/r', cfg, model: 'opus', permissionMode: 'auto', settingsFile: 's.json', env: {}, budgetUsd: 3, buildRole: 'builder', schema: { type: 'object' } });
  assert.deepEqual(o.outputFormat, { type: 'json_schema', schema: { type: 'object' } });
  const out = await o.hooks.PreToolUse[0].hooks[0]({ tool_name: 'Write', tool_input: { file_path: '/r/.lightsout/build/acceptance/F1.mjs' } });
  assert.equal(out.hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(buildSdkOptions({ root: '/r', cfg, model: 'opus', permissionMode: 'auto', budgetUsd: 1 }).outputFormat, undefined);
  assert.equal(DEFAULT_CONFIG.build.maxTries, 3);
  assert.ok(DEFAULT_CONFIG.build.total.usd > DEFAULT_CONFIG.build.session.usd);
});

test('cli: build flags', () => {
  const p = parseArgs(['build', 'a', 'shop', '--dir', 'x', '--usd', '50', '--sessions', '20', '--session-minutes=10', '--tries', '2', '--no-start', '--resume']);
  assert.equal(p.cmd, 'build');
  assert.deepEqual(p.args, ['a', 'shop']);
  const o = buildOptions(p.flags);
  assert.equal(o.dir, 'x');
  assert.equal(o.usd, 50);
  assert.equal(o.sessions, 20);
  assert.equal(o.sessionMinutes, 10);
  assert.equal(o.tries, 2);
  assert.equal(o.start, false);
  assert.equal(o.resume, true);
  assert.throws(() => buildOptions({ usd: 'lots' }), /--usd needs a number/);
});

test('build dir: starter files, and state.json and logs stay out of git', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lightsout-bd-'));
  try {
    const p = ensureBuildDir(dir);
    assert.match(fs.readFileSync(p.progress, 'utf8'), /reads this first/);
    assert.match(fs.readFileSync(p.gitignore, 'utf8'), /^state\.json$/m);
    assert.match(fs.readFileSync(p.gitignore, 'utf8'), /^logs\/$/m);
  } finally {
    cleanup(dir);
  }
});
