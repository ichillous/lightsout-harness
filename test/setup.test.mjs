import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { planSetup, detectPackageManager, onPath, withPathBlock, osKind, TOOLS, PATH_BLOCK_START, PATH_BLOCK_END } from '../src/setup.mjs';
import { parseArgs } from '../src/cli.mjs';
import { ROOT, makeRepo, cleanup } from './helpers.mjs';

const byId = (steps) => Object.fromEntries(steps.map((s) => [s.id, s]));

test('mac with Homebrew: brew for git and gh, the official script for Claude Code, skips what is there', () => {
  const s = byId(planSetup({ os: 'mac', pm: 'brew', present: { git: true } }));
  assert.equal(s.git.action, 'present');
  assert.equal(s.claude.action, 'install');
  assert.equal(s.claude.cmd, 'curl -fsSL https://claude.ai/install.sh | bash');
  assert.equal(s.gh.cmd, 'brew install gh');
  assert.equal(s.graphify, undefined, 'core profile has no extras');
});

test('windows: winget ids, PowerShell installer for Claude Code, Graphify with the Windows skill', () => {
  const s = byId(planSetup({ os: 'windows', pm: 'winget', profile: 'full', present: {} }));
  assert.match(s.git.cmd, /^winget install --id Git\.Git -e --source winget/);
  assert.match(s.gh.cmd, /--id GitHub\.cli /);
  assert.match(s.uv.cmd, /--id astral-sh\.uv /);
  // No Docker and no Java here: Java 21 first, then the official Neo4j server zip (Neo4j Desktop can't be driven by the harness).
  assert.match(s.neo4j.cmd, /--id Microsoft\.OpenJDK\.21 /);
  assert.match(s.neo4j.cmd, /neo4j-community-\$v-windows\.zip/);
  assert.equal(s.claude.shell, 'powershell');
  assert.equal(s.claude.cmd, 'irm https://claude.ai/install.ps1 | iex');
  assert.match(s.graphify.cmd, /uv tool install --python 3\.12 graphifyy/);
  assert.match(s.graphify.cmd, /graphify install --platform windows/);
});

test('full profile installs uv before Graphify; Graphify waits for uv', () => {
  const steps = planSetup({ os: 'linux', pm: 'apt', profile: 'full', present: {}, sudo: '' });
  const ids = steps.map((s) => s.id);
  assert.ok(ids.indexOf('uv') < ids.indexOf('graphify'));
  assert.equal(byId(steps).uv.cmd, 'curl -LsSf https://astral.sh/uv/install.sh | sh');
  assert.equal(byId(steps).graphify.action, 'install');
  // Neo4j comes from its official apt repo now (no Docker in this plan).
  assert.equal(byId(steps).neo4j.action, 'install');
  assert.match(byId(steps).neo4j.cmd, /debian\.neo4j\.com stable latest/);
});

test('linux apt: update runs once, with sudo; without a usable sudo it tells the person what to type', () => {
  const s = byId(planSetup({ os: 'linux', pm: 'apt', present: {} }));
  assert.equal(s.git.cmd, 'sudo apt-get update -qq && sudo apt-get install -y git');
  assert.equal(s.gh.cmd, 'sudo apt-get install -y gh');
  const n = byId(planSetup({ os: 'linux', pm: 'apt', present: {}, sudoOk: false }));
  assert.equal(n.git.action, 'manual');
  assert.match(n.git.note, /asks for your password.*apt-get install -y git/);
  assert.equal(n.claude.action, 'install', 'Claude Code installs in the home folder, no password');
});

test('mac without Homebrew points to the Homebrew line instead of failing silently', () => {
  const s = byId(planSetup({ os: 'mac', pm: null, present: {} }));
  assert.equal(s.git.action, 'manual');
  assert.match(s.git.note, /Homebrew/);
  assert.equal(s.claude.action, 'install');
});

test('Graphify without uv is manual', () => {
  const s = byId(planSetup({ os: 'mac', pm: null, profile: 'full', present: {} }));
  assert.equal(s.uv.action, 'install', 'uv has its own installer');
  assert.equal(s.graphify.action, 'install');
  const t = byId(planSetup({ os: 'windows', pm: null, profile: 'full', present: {} }));
  assert.equal(t.uv.action, 'install');
  assert.equal(t.uv.shell, 'powershell');
});

test('every tool has a name, a reason and a fallback link', () => {
  for (const t of TOOLS) {
    assert.ok(t.name && t.why && /^https:\/\//.test(t.url), t.id);
    assert.ok(['core', 'full'].includes(t.profile), t.id);
  }
});

test('package manager detection per OS', () => {
  const has = (set) => (b) => set.includes(b);
  assert.equal(detectPackageManager({ os: 'mac', has: has(['brew']) }), 'brew');
  assert.equal(detectPackageManager({ os: 'mac', has: has([]) }), null);
  assert.equal(detectPackageManager({ os: 'windows', has: has(['winget']) }), 'winget');
  assert.equal(detectPackageManager({ os: 'linux', has: has(['dnf', 'apk']) }), 'dnf');
  assert.equal(detectPackageManager({ os: 'linux', has: has(['apt-get']) }), 'apt');
  assert.equal(osKind('darwin'), 'mac');
  assert.equal(osKind('win32'), 'windows');
  assert.equal(osKind('linux'), 'linux');
});

test('onPath finds programs without running them', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lightsout-path-'));
  try {
    if (process.platform === 'win32') {
      fs.writeFileSync(path.join(dir, 'fakebin.cmd'), '@echo off\n');
      assert.ok(onPath('fakebin', { env: { PATH: dir, PATHEXT: '.EXE;.CMD' } }));
    } else {
      const p = path.join(dir, 'fakebin');
      fs.writeFileSync(p, '#!/bin/sh\n');
      fs.chmodSync(p, 0o755);
      assert.ok(onPath('fakebin', { env: { PATH: dir } }));
      fs.chmodSync(p, 0o644);
      assert.ok(!onPath('fakebin', { env: { PATH: dir } }), 'not executable');
    }
    assert.ok(!onPath('nothing-called-this', { env: { PATH: dir } }));
  } finally {
    cleanup(dir);
  }
});

test('the PATH block is added once and replaced in place', () => {
  const once = withPathBlock('alias ll="ls -l"\n', ['/h/.local/bin']);
  assert.ok(once.startsWith('alias ll="ls -l"\n'));
  assert.ok(once.includes(`${PATH_BLOCK_START}\nexport PATH="/h/.local/bin:$PATH"\n${PATH_BLOCK_END}\n`));
  const twice = withPathBlock(once, ['/h/.local/bin', '/h/.lightsout/node/bin']);
  assert.equal(twice.split(PATH_BLOCK_START).length, 2, 'one block only');
  assert.ok(twice.includes('/h/.lightsout/node/bin'));
  assert.equal(withPathBlock(twice, ['/h/.local/bin', '/h/.lightsout/node/bin']), twice);
  assert.ok(withPathBlock('', ['/x']).startsWith(PATH_BLOCK_START));
});

test('cli parses setup flags', () => {
  assert.deepEqual(parseArgs(['setup', '--full', '--dry-run', '--no-sign-in']).flags, { full: true, 'dry-run': true, 'no-sign-in': true });
  assert.equal(parseArgs(['setup', '--profile', 'full']).flags.profile, 'full');
});

test('setup --dry-run plans without installing, then previews init in a repo', () => {
  const dir = makeRepo({ 'package.json': JSON.stringify({ name: 'x', scripts: { test: 'node -e 0' } }) });
  try {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'cli', 'lightsout-harness.js'), 'setup', '--dry-run', '--full', '--no-sign-in'], { cwd: dir, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /dry run, nothing is installed/);
    for (const name of ['Git', 'Claude Code', 'GitHub CLI', 'uv', 'Graphify', 'Neo4j']) assert.ok(r.stdout.includes(name), name);
    assert.match(r.stdout, /init \(dry run, nothing written\)/);
    assert.ok(!fs.existsSync(path.join(dir, '.lightsout')), 'dry run writes nothing');
  } finally {
    cleanup(dir);
  }
});

test('setup rejects an unknown profile', () => {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'cli', 'lightsout-harness.js'), 'setup', '--profile', 'huge', '--dry-run'], { encoding: 'utf8' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /--profile must be one of: core, full/);
});

test('install.sh is valid bash and its dry run hands over to setup', { skip: process.platform === 'win32' }, () => {
  const script = path.join(ROOT, 'install.sh');
  assert.equal(spawnSync('bash', ['-n', script]).status, 0);
  const r = spawnSync('bash', [script, '--dry-run', '--no-sign-in', '--no-init'], { encoding: 'utf8', env: { ...process.env, LIGHTSOUT_LOCAL: ROOT } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Dry run: nothing is installed/);
  assert.match(r.stdout, /setup --dry-run --no-sign-in --no-init/);
  assert.match(r.stdout, /lightsout-harness setup · /);
});

test('install.ps1 parses and its dry run hands over to setup', { skip: process.platform !== 'win32' }, () => {
  const script = path.join(ROOT, 'install.ps1');
  const r = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-DryRun', '-NoSignIn', '-NoInit'], { encoding: 'utf8', env: { ...process.env, LIGHTSOUT_LOCAL: ROOT } });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stdout, /setup --dry-run --no-sign-in --no-init/);
  assert.match(r.stdout, /lightsout-harness setup · Windows/);
});

test('installers run the package from the GitHub repo, never "whatever has this name on npm"', () => {
  for (const f of ['install.sh', 'install.ps1']) {
    const text = fs.readFileSync(path.join(ROOT, f), 'utf8');
    assert.ok(text.includes('github:ichillous/lightsout-harness'), f);
    assert.ok(!/npm(\.cmd)? view/.test(text), f);
  }
});
