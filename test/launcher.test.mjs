// Commands work without npm: plugin skills use the plugin's own folder, init writes a repo launcher,
// and no shipped text tells anyone to run `npx lightsout-harness` (it is not on npm yet).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { makeRepo, cleanup, silent, DEMO_FILES, ROOT } from './helpers.mjs';
import { init, repoSkill, VERSION } from '../src/init.mjs';
import { restore } from '../src/restore.mjs';
import { forRepo, PLUGIN_CMD, REPO_CMD, LAUNCHER, LAUNCHER_SH, LAUNCHER_CMD, HARNESS_STATE } from '../src/lib/launcher.mjs';

const read = (dir, rel) => fs.readFileSync(path.join(dir, rel), 'utf8');
const exists = (dir, rel) => fs.existsSync(path.join(dir, rel));
const BARE_NPX = /\bnpx (?:-y )?lightsout-harness\b/;
// A line may still name the npm form when it says that form is for after the package is on npm.
const ABOUT_NPM = /npm publish|is on npm|not on npm|after .*publish|once .*npm/i;

function walk(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(abs));
    else out.push(abs);
  }
  return out;
}

/** The shipped files this part of the harness owns. */
function ownedFiles() {
  const files = ['README.md', 'src/init.mjs', 'src/lib/blueprints.mjs', 'src/lib/launcher.mjs'].map((f) => path.join(ROOT, f));
  for (const d of ['docs', 'harness/blueprints', 'harness/skills', '.claude-plugin']) files.push(...walk(path.join(ROOT, d)));
  return files.filter((f) => /\.(md|mjs|js|json)$/.test(f));
}

test('no shipped skill, blueprint, doc or init text calls bare `npx lightsout-harness`', () => {
  const bad = [];
  for (const f of ownedFiles()) {
    const lines = fs.readFileSync(f, 'utf8').split(/\r?\n/);
    lines.forEach((line, i) => {
      if (BARE_NPX.test(line) && !ABOUT_NPM.test(line)) bad.push(`${path.relative(ROOT, f)}:${i + 1}: ${line.trim()}`);
    });
  }
  assert.deepEqual(bad, [], 'use the plugin path, the repo launcher, or npx github:ichillous/lightsout-harness');
});

test('plugin skills run the CLI from the plugin folder; init turns that into the repo launcher', () => {
  const skills = walk(path.join(ROOT, 'harness', 'skills')).filter((f) => f.endsWith('SKILL.md'));
  assert.ok(skills.some((f) => fs.readFileSync(f, 'utf8').includes(PLUGIN_CMD)));
  // ${CLAUDE_PLUGIN_ROOT} is filled in only in a skill's own body, so reference files never use it.
  for (const f of walk(path.join(ROOT, 'harness', 'blueprints'))) {
    if (!f.endsWith('SKILL.md')) assert.ok(!fs.readFileSync(f, 'utf8').includes('CLAUDE_PLUGIN_ROOT'), path.relative(ROOT, f));
  }
  assert.equal(forRepo(`run ${PLUGIN_CMD} doctor, then npx lightsout-harness graph up and npx -y lightsout-harness x`), `run ${REPO_CMD} doctor, then ${REPO_CMD} graph up and ${REPO_CMD} x`);
  assert.equal(forRepo('npx github:ichillous/lightsout-harness build'), 'npx github:ichillous/lightsout-harness build');
  const [rel, text] = repoSkill('build/SKILL.md', `---\nname: build\ndescription: x\n---\n${PLUGIN_CMD} build "$ARGUMENTS"\n`);
  assert.equal(rel, '.claude/skills/lightsout-build/SKILL.md');
  assert.match(text, /^name: lightsout-build$/m);
  assert.ok(text.includes(`${REPO_CMD} build`));
  assert.deepEqual(repoSkill('lightsout-ship/SKILL.md', 'x')[0], '.claude/skills/lightsout-ship/SKILL.md');
});

test('init writes the launcher and repo-ready skills; the launcher runs this copy; restore removes it', () => {
  const dir = makeRepo(DEMO_FILES);
  try {
    const logs = [];
    const s = init({ cwd: dir, log: (l) => logs.push(l) });
    for (const rel of [LAUNCHER, LAUNCHER_SH, LAUNCHER_CMD]) assert.ok(s.created.includes(rel), rel);
    assert.match(read(dir, LAUNCHER_CMD), /\r\n/);
    if (process.platform !== 'win32') assert.ok(fs.statSync(path.join(dir, LAUNCHER_SH)).mode & 0o111, 'the shell shim is executable');
    // The launcher is committed, so it holds no path from this computer. The path is in the gitignored state file.
    assert.ok(!read(dir, LAUNCHER).includes(ROOT));
    assert.equal(JSON.parse(read(dir, HARNESS_STATE)).root, path.resolve(ROOT));
    assert.ok(execFileSync('git', ['check-ignore', HARNESS_STATE], { cwd: dir, encoding: 'utf8' }).trim());

    // Every copied skill, agent, blueprint and the CLAUDE.md block use the launcher.
    const copied = [...walk(path.join(dir, '.claude', 'skills')), ...walk(path.join(dir, '.claude', 'agents')), ...walk(path.join(dir, '.claude', 'lightsout', 'blueprints')), path.join(dir, 'CLAUDE.md')].filter((f) => f.endsWith('.md'));
    for (const f of copied) {
      const text = fs.readFileSync(f, 'utf8');
      assert.ok(!text.includes('CLAUDE_PLUGIN_ROOT'), path.relative(dir, f));
      assert.ok(!BARE_NPX.test(text), path.relative(dir, f));
    }
    assert.ok(read(dir, '.claude/skills/lightsout-neo4j/SKILL.md').includes(`${REPO_CMD} graph status`));
    assert.match(read(dir, '.claude/skills/lightsout-build/SKILL.md'), /^name: lightsout-build$/m);
    assert.ok(!exists(dir, '.claude/skills/build'));
    assert.ok(logs.join('\n').includes(`${REPO_CMD} build`));
    assert.ok(!BARE_NPX.test(logs.join('\n')));

    // It runs this checkout's CLI.
    const out = execFileSync(process.execPath, [LAUNCHER, '--version'], { cwd: dir, encoding: 'utf8' }).trim();
    assert.equal(out, VERSION);
    if (process.platform !== 'win32') assert.equal(execFileSync(path.join(dir, LAUNCHER_SH), ['--version'], { cwd: dir, encoding: 'utf8' }).trim(), VERSION);

    restore({ cwd: dir, id: s.backupId, log: silent });
    assert.ok(!exists(dir, LAUNCHER));
  } finally {
    cleanup(dir);
  }
});

test('the launcher finds LIGHTSOUT_HOME first, then the newest Claude Code plugin copy', () => {
  const dir = makeRepo(DEMO_FILES);
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lightsout-home-')));
  const fakeHarness = (where, version) => {
    fs.mkdirSync(path.join(where, 'cli'), { recursive: true });
    fs.writeFileSync(path.join(where, 'package.json'), JSON.stringify({ name: 'lightsout-harness', version }));
    fs.writeFileSync(path.join(where, 'cli', 'lightsout-harness.js'), `console.log('fake ${version} ' + process.argv.slice(2).join(' '));\n`);
  };
  try {
    init({ cwd: dir, log: silent });
    fs.rmSync(path.join(dir, HARNESS_STATE));
    const plugins = path.join(home, '.claude', 'plugins');
    fakeHarness(path.join(plugins, 'cache', 'lightsout', 'lightsout-harness', '0.9.0'), '0.9.0');
    fakeHarness(path.join(plugins, 'cache', 'lightsout', 'lightsout-harness', '0.10.1'), '0.10.1');
    fs.mkdirSync(path.join(plugins, 'cache', 'other', 'not-ours', '1.0.0'), { recursive: true });
    const env = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude') };
    delete env.LIGHTSOUT_HOME;
    delete env.CLAUDE_PLUGIN_ROOT;
    const runIt = (e) => spawnSync(process.execPath, [LAUNCHER, 'context', 'a b'], { cwd: dir, env: e, encoding: 'utf8' });
    const fromPlugin = runIt(env);
    assert.equal(fromPlugin.status, 0, fromPlugin.stderr);
    assert.equal(fromPlugin.stdout.trim(), 'fake 0.10.1 context a b');
    const mine = path.join(home, 'checkout');
    fakeHarness(mine, '0.0.1');
    assert.equal(runIt({ ...env, LIGHTSOUT_HOME: mine }).stdout.trim(), 'fake 0.0.1 context a b');
  } finally {
    cleanup(dir);
    cleanup(home);
  }
});
