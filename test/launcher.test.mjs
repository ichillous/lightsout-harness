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
import { forRepo, PLUGIN_CMD, REPO_CMD, LAUNCHER, LAUNCHER_SH, LAUNCHER_CMD, HARNESS_STATE, GITHUB_CMD, lightsoutCommand, lightsoutPrefix } from '../src/lib/launcher.mjs';
import { formatFlags } from '../harness/hooks/lib/verify.mjs';
import { createClient } from '../harness/hooks/lib/neo4j.mjs';
import { recordPluginRoot, DEFAULT_CONFIG } from '../harness/hooks/lib/common.mjs';
import { judge } from '../harness/hooks/lib/guard.mjs';
import { helpText } from '../src/cli.mjs';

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

/** Every file the package ships (package.json "files"), plus docs/, except CHANGELOG.md (history). */
function shippedFiles() {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const out = [path.join(ROOT, 'package.json')];
  for (const entry of [...pkg.files, 'docs/']) {
    const abs = path.join(ROOT, entry);
    if (!fs.existsSync(abs)) continue;
    if (fs.statSync(abs).isDirectory()) out.push(...walk(abs).filter((f) => !f.split(path.sep).includes('node_modules') && !f.split(path.sep).includes('data')));
    else out.push(abs);
  }
  return [...new Set(out)].filter((f) => path.basename(f) !== 'CHANGELOG.md' && !/\.(png|jpe?g|gif|ico|woff2?)$/i.test(f));
}

test('no shipped file tells anyone to run bare `npx lightsout-harness` (only CHANGELOG history may)', () => {
  const bad = [];
  const files = shippedFiles();
  for (const must of ['src/cli.mjs', 'harness/hooks/lib/verify.mjs', 'harness/hooks/lib/neo4j.mjs', 'harness/dashboard/app.js', 'harness/neo4j/queries.cypher', 'PRIVACY.md', 'examples/machine-shop/ops/mcp/README.md']) {
    assert.ok(files.includes(path.join(ROOT, must)), `${must} is checked`);
  }
  for (const f of files) {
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

/** A folder that looks like a copy of lightsout-harness, whose CLI prints its version and arguments. */
function fakeHarness(where, version) {
  fs.mkdirSync(path.join(where, 'cli'), { recursive: true });
  fs.writeFileSync(path.join(where, 'package.json'), JSON.stringify({ name: 'lightsout-harness', version }));
  fs.writeFileSync(path.join(where, 'cli', 'lightsout-harness.js'), `console.log('fake ${version} ' + process.argv.slice(2).join(' '));\n`);
}

test('lightsoutCommand names what works: the repo launcher, else the plugin copy, else GitHub', () => {
  const dir = makeRepo(DEMO_FILES);
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lightsout-plugin-')));
  try {
    const noPlugin = { PATH: process.env.PATH };
    assert.equal(lightsoutCommand('graph up', { dir, env: noPlugin }), `${GITHUB_CMD} graph up`);
    // A plugin root without the CLI in it is not used.
    assert.equal(lightsoutCommand('doctor', { dir, env: { CLAUDE_PLUGIN_ROOT: home } }), `${GITHUB_CMD} doctor`);
    fakeHarness(home, '1.0.0');
    assert.equal(lightsoutCommand('doctor', { dir, env: { CLAUDE_PLUGIN_ROOT: home } }), `node "${path.join(home, 'cli', 'lightsout-harness.js')}" doctor`);
    init({ cwd: dir, log: silent });
    // The launcher wins, from the repo root and (as a relative path) from a folder inside it.
    assert.equal(lightsoutCommand('graph up', { dir, env: { CLAUDE_PLUGIN_ROOT: home } }), `${REPO_CMD} graph up`);
    fs.mkdirSync(path.join(dir, 'src', 'deep'), { recursive: true });
    assert.equal(lightsoutPrefix({ dir: path.join(dir, 'src', 'deep'), env: noPlugin }), 'node ../../.lightsout/bin/lightsout.mjs');
    // A hook's folder comes from CLAUDE_PROJECT_DIR when no folder is given.
    assert.equal(lightsoutPrefix({ env: { CLAUDE_PROJECT_DIR: dir } }), REPO_CMD);
    // What the hooks tell Claude.
    assert.ok(formatFlags([{ file: 'a.js', line: 1, message: 'x', name: 'x' }], { root: dir }).includes(`\`${REPO_CMD} context "<name>"\``));
    const other = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lightsout-bare-')));
    try {
      const prev = process.env.CLAUDE_PLUGIN_ROOT;
      delete process.env.CLAUDE_PLUGIN_ROOT;
      try {
        assert.ok(formatFlags([{ file: 'a.js', line: 1, message: 'x', name: 'x' }], { root: other }).includes(`\`${GITHUB_CMD} context "<name>"\``));
      } finally {
        if (prev !== undefined) process.env.CLAUDE_PLUGIN_ROOT = prev;
      }
    } finally {
      cleanup(other);
    }
  } finally {
    cleanup(dir);
    cleanup(home);
  }
});

test('a refused Neo4j password says how to fix it with a command that works here', async () => {
  const dir = makeRepo(DEMO_FILES);
  try {
    init({ cwd: dir, log: silent });
    const fetchImpl = async () => new Response('', { status: 401 });
    await assert.rejects(createClient({ url: 'http://127.0.0.1:7474', password: 'not-shown', fetchImpl, root: dir }).ping(), (e) => {
      assert.equal(e.kind, 'auth');
      assert.equal(e.message, `Neo4j refused the saved password. Run: ${REPO_CMD} graph up`);
      assert.ok(!e.message.includes('not-shown'));
      return true;
    });
  } finally {
    cleanup(dir);
  }
});

test('the plugin notes its copy for the launcher; init keeps that note; builders cannot edit the launcher', () => {
  const dir = makeRepo(DEMO_FILES);
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lightsout-home-')));
  try {
    const plugin = path.join(home, 'plugin-copy');
    fakeHarness(plugin, '7.0.0');
    // No .lightsout/ yet: nothing is written in a repo that never used the harness.
    assert.equal(recordPluginRoot(dir, { CLAUDE_PLUGIN_ROOT: plugin }), false);
    assert.ok(!exists(dir, HARNESS_STATE));
    init({ cwd: dir, log: silent });
    assert.equal(recordPluginRoot(dir, { CLAUDE_PLUGIN_ROOT: plugin }), true);
    assert.equal(recordPluginRoot(dir, { CLAUDE_PLUGIN_ROOT: plugin }), false, 'written once');
    assert.equal(JSON.parse(read(dir, HARNESS_STATE)).plugin, plugin);
    init({ cwd: dir, log: silent });
    const st = JSON.parse(read(dir, HARNESS_STATE));
    assert.equal(st.plugin, plugin);
    assert.equal(st.root, path.resolve(ROOT));
    // With the init copy gone, the launcher runs the plugin copy it was told about.
    fs.writeFileSync(path.join(dir, HARNESS_STATE), JSON.stringify({ root: path.join(home, 'gone'), plugin }));
    const env = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude') };
    delete env.LIGHTSOUT_HOME;
    delete env.CLAUDE_PLUGIN_ROOT;
    const r = spawnSync(process.execPath, [LAUNCHER, 'doctor'], { cwd: dir, env, encoding: 'utf8' });
    assert.equal(r.stdout.trim(), 'fake 7.0.0 doctor', r.stderr);
    // The session-start hook does it too, even where the plugin steps aside for the repo's own hooks.
    fs.writeFileSync(path.join(dir, HARNESS_STATE), JSON.stringify({ root: path.resolve(ROOT) }));
    const hook = spawnSync(process.execPath, [path.join(ROOT, 'harness', 'hooks', 'session-start.mjs')], { cwd: dir, input: JSON.stringify({ cwd: dir }), env: { ...env, CLAUDE_PLUGIN_ROOT: plugin, CLAUDE_PROJECT_DIR: dir }, encoding: 'utf8' });
    assert.equal(hook.status, 0);
    assert.equal(JSON.parse(read(dir, HARNESS_STATE)).plugin, plugin);
    // The launcher is a factory file: a build or run session cannot rewrite it.
    assert.ok(DEFAULT_CONFIG.protect.includes('.lightsout/bin/'));
    assert.equal(judge('Write', { file_path: path.join(dir, LAUNCHER) }, { runMode: true }).decision, 'deny');
    assert.equal(judge('Write', { file_path: path.join(dir, LAUNCHER) }, { runMode: false }).decision, 'allow');
  } finally {
    cleanup(dir);
    cleanup(home);
  }
});

test('help and blueprint list: every command in the form that works, names lined up', () => {
  const help = helpText('node .lightsout/bin/lightsout.mjs');
  assert.ok(!BARE_NPX.test(help));
  assert.match(help, /^ {2}node \.lightsout\/bin\/lightsout\.mjs build "<what to build>" \[options\]$/m);
  // The second line of a two-line description still starts under the first.
  const lines = help.split('\n');
  const up = lines.findIndex((l) => l.includes(' graph up ') && l.includes('Start this repo'));
  assert.equal(lines[up + 1].search(/\S/), lines[up].indexOf('Start this repo'));
  const out = execFileSync(process.execPath, [path.join(ROOT, 'cli', 'lightsout-harness.js'), 'blueprint', 'list'], { encoding: 'utf8' });
  const rows = out.split('\n').filter((l) => /^[a-z][a-z-]+ {2,}\S/.test(l));
  assert.ok(rows.length >= 4, out);
  const starts = new Set(rows.map((l) => l.search(/ {2}\S/) + 2));
  assert.equal(starts.size, 1, `titles line up:\n${out}`);
  assert.ok(rows.some((l) => l.startsWith('ops-dashboard  ')));
});
