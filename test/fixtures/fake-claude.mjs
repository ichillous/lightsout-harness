#!/usr/bin/env node
// A stand-in for the `claude` CLI so the factory loop can be tested without a model.
// FAKE_SCENARIO picks the behavior:
//   fix-on-2   the first build round leaves the test red, the fix round makes it green
//   green      the first build round makes it green
//   never      never makes it green (round cap)
//   hang       sleeps forever (time cap)
//   tamper     tries to weaken the checks in .lightsout/config.json, then fixes the code on round 2
//   skip       adds a skipped test, then removes it on round 2
//   propose    plan stage proposes checks (repo starts with none)
//   badjson    prints garbage instead of JSON
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

const argv = process.argv.slice(2);
if (argv.includes('--version')) {
  console.log('9.9.9 (Claude Code, fake)');
  process.exit(0);
}
if (argv.includes('--help')) {
  console.log('--permission-prompts --max-budget-usd --session-id --resume --model --settings');
  process.exit(0);
}

// Real Claude Code refuses to start inside another session when it inherits CLAUDECODE. So does this.
if (process.env.CLAUDECODE) {
  console.error('Error: Claude Code cannot be launched inside another Claude Code session.');
  process.exit(1);
}
const chunks = [];
for await (const c of process.stdin) chunks.push(c);
const prompt = Buffer.concat(chunks).toString('utf8');
const cwd = process.cwd();
const scenario = process.env.FAKE_SCENARIO || 'green';
const callsFile = path.join(cwd, '.lightsout', 'state', 'fake-calls.json');
fs.mkdirSync(path.dirname(callsFile), { recursive: true });
const calls = fs.existsSync(callsFile) ? JSON.parse(fs.readFileSync(callsFile, 'utf8')) : [];
const sidIdx = argv.indexOf('--session-id');
const resIdx = argv.indexOf('--resume');
const sessionId = resIdx >= 0 ? argv[resIdx + 1] : sidIdx >= 0 ? argv[sidIdx + 1] : 'fake-session';
const stage = prompt.includes('planning stage') ? 'plan' : prompt.includes('ship it with the lightsout-ship skill') ? 'ship' : 'build';
calls.push({ stage, args: argv, blueprint: (prompt.match(/\.claude\/lightsout\/blueprints\/\w+\/SKILL\.md/) || [null])[0], env: { LIGHTSOUT_RUN: process.env.LIGHTSOUT_RUN, SECRET_TOKEN: process.env.SECRET_TOKEN ?? null, CLAUDECODE: process.env.CLAUDECODE ?? null } });
fs.writeFileSync(callsFile, JSON.stringify(calls, null, 2));
const buildCalls = calls.filter((c) => c.stage === 'build').length;

const commit = (msg) => {
  execSync('git add -A', { cwd, stdio: 'ignore' });
  execSync(`git commit -q -m "${msg}" --no-verify`, { cwd, stdio: 'ignore' });
};
const makeGreen = () => {
  fs.writeFileSync(path.join(cwd, 'ok.txt'), 'ok\n');
  commit('feat: make it green');
};

if (stage === 'plan') {
  const m = prompt.match(/Write the plan to (\S+)/);
  if (m) {
    fs.mkdirSync(path.dirname(path.join(cwd, m[1])), { recursive: true });
    fs.writeFileSync(path.join(cwd, m[1]), '# Plan\n- Goal: make ok.txt exist\n');
  }
  const c = prompt.match(/Write (\S+proposed-checks\.json)/);
  if (c && scenario === 'propose') fs.writeFileSync(path.join(cwd, c[1]), JSON.stringify([{ name: 'test', cmd: 'node test.js' }]));
} else if (stage === 'build') {
  if (scenario === 'hang') {
    await new Promise(() => setInterval(() => {}, 1000));
  }
  if (scenario === 'green' || scenario === 'propose') makeGreen();
  if (scenario === 'fix-on-2' && buildCalls >= 2) makeGreen();
  if (scenario === 'tamper') {
    if (buildCalls === 1) {
      const cfgFile = path.join(cwd, '.lightsout', 'config.json');
      const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
      cfg.checks = [{ name: 'test', cmd: 'node -e 0' }];
      fs.writeFileSync(cfgFile, JSON.stringify(cfg));
    } else makeGreen();
  }
  if (scenario === 'skip') {
    if (buildCalls === 1) {
      fs.writeFileSync(path.join(cwd, 'extra.test.js'), "it.skip('hard case', () => {});\n");
      fs.writeFileSync(path.join(cwd, 'ok.txt'), 'ok\n');
      commit('test: skip the hard one');
    } else {
      fs.rmSync(path.join(cwd, 'extra.test.js'));
      commit('test: remove the skip');
    }
  }
}

if (scenario === 'badjson') {
  console.log('this is not json');
  process.exit(1);
}
console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: Number(process.env.FAKE_COST || 0.1), session_id: sessionId, result: `fake ${stage} done` }));
