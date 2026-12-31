// Blueprints: the ERP skill pack, init copying it and registering the ops server, and run --blueprint.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { makeRepo, cleanup, silent, DEMO_FILES, FAKE_CLAUDE } from './helpers.mjs';
import { init } from '../src/init.mjs';
import { restore } from '../src/restore.mjs';
import { run, EXIT } from '../src/run.mjs';
import { parseArgs, main } from '../src/cli.mjs';
import { planPrompt, buildPrompt } from '../src/lib/prompts.mjs';
import { listBlueprints, getBlueprint, parseFrontmatter, mergeMcpJson, repoSkillPath, smokeCheck, pickBlueprint, OPS_SERVER_NAME } from '../src/lib/blueprints.mjs';
import { loadConfig, DEFAULT_CONFIG } from '../harness/hooks/lib/common.mjs';
import * as fakeSdk from './fixtures/fake-sdk.mjs';

const read = (dir, rel) => fs.readFileSync(path.join(dir, rel), 'utf8');
const exists = (dir, rel) => fs.existsSync(path.join(dir, rel));
const gitOut = (dir, ...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
const SKILL = '.claude/lightsout/blueprints/erp/SKILL.md';
const ALL_BLUEPRINTS = ['erp', 'marketplace', 'ops-dashboard', 'saas'];
const MODULES = ['plant-to-config', 'audit', 'items-units-boms', 'inventory', 'purchasing-receiving', 'production', 'sales-shipping', 'labels', 'invoices'];

test('every blueprint: valid frontmatter, every module file with entities, states, invariants and tests, under 25 KB', () => {
  const all = listBlueprints();
  assert.deepEqual(all.map((b) => b.name), ALL_BLUEPRINTS);
  for (const bp of all) {
    const fm = parseFrontmatter(fs.readFileSync(bp.skillFile, 'utf8'));
    assert.equal(fm.name, `lightsout-blueprint-${bp.name}`);
    assert.ok(fm.description.length > 40, bp.name);
    assert.ok(bp.bytes < 25 * 1024, `${bp.name}: ${bp.bytes} bytes`);
    assert.ok(bp.modules.length >= 6, `${bp.name} lists its modules`);
    assert.ok(bp.keywords.length >= 5, `${bp.name} lists keywords for picking it`);
    assert.match(bp.config, /\.config\.json$/);
    const skill = fs.readFileSync(bp.skillFile, 'utf8');
    for (const section of ['## Order of work', '## Rules for every module', '## Acceptance tests']) assert.ok(skill.includes(section), `${bp.name}: ${section}`);
    assert.match(skill, /`T-core-1`/, bp.name);
    const ids = new Set();
    for (const m of bp.modules) {
      const rel = `references/${m}.md`;
      assert.ok(bp.files.includes(rel), `${bp.name}/${rel}`);
      assert.ok(skill.includes(`(${rel})`), `${bp.name}: SKILL.md links ${rel}`);
      const text = fs.readFileSync(path.join(bp.dir, rel), 'utf8');
      assert.match(text, /## Tests/, rel);
      for (const id of text.match(/`T-[\w-]+`/g) || []) {
        assert.ok(!ids.has(id), `${bp.name}: ${id} is used twice`);
        ids.add(id);
      }
      assert.ok(ids.size > 0, rel);
      const isConfig = m.endsWith('-to-config');
      if (isConfig) assert.match(text, /```json[\s\S]*"modules"[\s\S]*"roles"[\s\S]*```/, `${bp.name}/${rel}`);
      if (!isConfig && m !== 'audit') {
        assert.match(text, /## Entit(y|ies)/, `${bp.name}/${rel}`);
        assert.match(text, /## Invariants/, `${bp.name}/${rel}`);
        // erp keeps state tables only where a document moves (checked below); the newer packs have one per module.
        if (bp.name !== 'erp') assert.match(text, /## .*states\n\| (\w+ )?from \| to \|/i, `${bp.name}/${rel} has a states table`);
      }
    }
  }
  const bp = getBlueprint('erp');
  assert.deepEqual(bp.modules, MODULES);
  for (const m of ['purchasing-receiving', 'production', 'sales-shipping', 'invoices']) assert.match(fs.readFileSync(path.join(bp.dir, `references/${m}.md`), 'utf8'), /states/i, m);
  assert.equal(bp.ops.dir, 'ops/mcp');
  assert.equal(bp.ops.tools.length, 11);
  assert.equal(repoSkillPath(bp), SKILL);
  assert.equal(smokeCheck(bp).cmd, `node .claude/lightsout/mcp-smoke.mjs ops/mcp/server.mjs --expect ${bp.ops.tools.join(',')}`);
  for (const name of ['saas', 'marketplace', 'ops-dashboard']) assert.equal(getBlueprint(name).ops, null, `${name} has no ops server, so a run adds no mcp-smoke check`);
  assert.throws(() => getBlueprint('crm'), (err) => err.exit === EXIT.SETUP && /blueprint list/.test(err.message));
  assert.equal(DEFAULT_CONFIG.blueprint, null);
});

test('pickBlueprint: a plain request picks the pack it clearly fits, or none', () => {
  const pick = (r) => (pickBlueprint(r) || {}).name || null;
  assert.equal(pick('A booking app for a barbershop with online payments and reviews'), 'marketplace');
  assert.equal(pick('A marketplace where tutors list lessons and students book them'), 'marketplace');
  assert.equal(pick('A SaaS for dental clinics: each clinic signs up as a workspace, invites staff, picks a subscription'), 'saas');
  assert.equal(pick('An internal tool where managers approve expense requests, import a CSV and see weekly reports'), 'ops-dashboard');
  assert.equal(pick('20-person machine shop. We buy aluminum bar, machine brackets, ship UPS, print 4x6 Zebra labels.'), 'erp');
  assert.equal(pick('a to-do list'), null);
  assert.equal(pick(''), null);
  assert.deepEqual(pickBlueprint('a booking marketplace').matched.sort(), ['booking', 'marketplace']);
  // A tie is no clear fit.
  const fake = [{ name: 'a', keywords: ['shop'] }, { name: 'b', keywords: ['shop'] }];
  assert.equal(pickBlueprint('a shop', fake), null);
});

test('prompts name the blueprint skill and the ops server only when a blueprint is used', () => {
  const cfg = { ...DEFAULT_CONFIG, checks: [{ name: 'test', cmd: 'npm test' }] };
  const blueprint = { name: 'erp', skillPath: SKILL, opsDir: 'ops/mcp' };
  const plan = planPrompt({ request: 'a machine shop', planFile: 'p.md', checksFile: 'c.json', needChecks: false, cfg, blueprint });
  assert.ok(plan.includes(SKILL));
  assert.match(plan, /T-\.\.\. names/);
  assert.match(plan, /mcp-smoke/);
  const build = buildPrompt({ request: 'a machine shop', planFile: 'p.md', cfg, blueprint });
  assert.ok(build.includes(SKILL));
  assert.match(build, /ops\/mcp\/README\.md/);
  assert.ok(!planPrompt({ request: 'x', planFile: 'p.md', checksFile: 'c.json', needChecks: false, cfg }).includes('Blueprint'));
  assert.ok(!buildPrompt({ request: 'x', planFile: 'p.md', cfg }).includes('Blueprint'));
});

test('init copies the blueprints and the smoke check; no .mcp.json until the repo has an ops server', () => {
  const dir = makeRepo(DEMO_FILES);
  try {
    const s = init({ cwd: dir, log: silent });
    assert.ok(exists(dir, SKILL));
    assert.ok(exists(dir, '.claude/lightsout/blueprints/erp/references/labels.md'));
    for (const name of ALL_BLUEPRINTS) assert.ok(exists(dir, `.claude/lightsout/blueprints/${name}/SKILL.md`), name);
    // The copies run the CLI through the repo's launcher, not the plugin's folder.
    assert.ok(!read(dir, SKILL).includes('CLAUDE_PLUGIN_ROOT'));
    assert.match(read(dir, SKILL), /node \.lightsout\/bin\/lightsout\.mjs dashboard/);
    assert.ok(exists(dir, '.claude/lightsout/mcp-smoke.mjs'));
    assert.ok(!exists(dir, '.mcp.json'));
    assert.equal(s.mcp, 'none');
    // The blueprints sit in the protected folder, so a run can't rewrite them.
    assert.ok(loadConfig(dir).protect.includes('.claude/lightsout/'));
  } finally {
    cleanup(dir);
  }
});

test('init registers the ops server in .mcp.json: merges, never clobbers, and restore puts it back', () => {
  const theirs = { mcpServers: { github: { command: 'gh-mcp', args: ['--stdio'] } }, other: true };
  const dir = makeRepo({ ...DEMO_FILES, 'ops/mcp/server.mjs': '// app server\n', '.mcp.json': JSON.stringify(theirs) });
  try {
    const s = init({ cwd: dir, log: silent });
    assert.equal(s.mcp, 'registered');
    assert.ok(s.modified.includes('.mcp.json'));
    const merged = JSON.parse(read(dir, '.mcp.json'));
    assert.deepEqual(merged.mcpServers.github, theirs.mcpServers.github);
    assert.equal(merged.other, true);
    assert.deepEqual(merged.mcpServers[OPS_SERVER_NAME].args, ['ops/mcp/server.mjs']);
    assert.equal(merged.mcpServers[OPS_SERVER_NAME].command, 'node');
    assert.ok(!JSON.stringify(merged).includes('fake-'), 'no secret values, only ${VAR} references');
    assert.equal(merged.mcpServers[OPS_SERVER_NAME].env.OPS_API_TOKEN, '${OPS_API_TOKEN:-}');
    // Running init again changes nothing.
    assert.ok(!init({ cwd: dir, log: silent }).modified.includes('.mcp.json'));
    // The app's own server file is never touched.
    assert.equal(read(dir, 'ops/mcp/server.mjs'), '// app server\n');
    restore({ cwd: dir, id: s.backupId, log: silent });
    assert.deepEqual(JSON.parse(read(dir, '.mcp.json')), theirs);
  } finally {
    cleanup(dir);
  }
});

test('init: a hand-edited lightsout-ops entry is kept, a new .mcp.json is removed on restore, a broken one is left alone', () => {
  const mine = { mcpServers: { [OPS_SERVER_NAME]: { command: 'node', args: ['custom/server.mjs'] } } };
  assert.deepEqual(mergeMcpJson(mine, 'ops/mcp'), mine);
  assert.deepEqual(Object.keys(mergeMcpJson(null, 'ops/mcp').mcpServers), [OPS_SERVER_NAME]);

  const kept = makeRepo({ ...DEMO_FILES, 'ops/mcp/server.mjs': '//\n', '.mcp.json': JSON.stringify(mine, null, 4) });
  try {
    init({ cwd: kept, log: silent });
    assert.equal(read(kept, '.mcp.json'), JSON.stringify(mine, null, 4));
  } finally {
    cleanup(kept);
  }

  const fresh = makeRepo({ ...DEMO_FILES, 'ops/mcp/server.mjs': '//\n' });
  try {
    const s = init({ cwd: fresh, log: silent });
    assert.ok(s.created.includes('.mcp.json'));
    restore({ cwd: fresh, id: s.backupId, log: silent });
    assert.ok(!exists(fresh, '.mcp.json'));
    assert.ok(exists(fresh, 'ops/mcp/server.mjs'));
  } finally {
    cleanup(fresh);
  }

  const broken = makeRepo({ ...DEMO_FILES, 'ops/mcp/server.mjs': '//\n', '.mcp.json': '{ nope' });
  try {
    const logs = [];
    const s = init({ cwd: broken, log: (l) => logs.push(l) });
    assert.equal(s.mcp, 'invalid');
    assert.equal(read(broken, '.mcp.json'), '{ nope');
    assert.match(logs.join('\n'), /\.mcp\.json is not valid JSON/);
  } finally {
    cleanup(broken);
  }
});

async function blueprintRun({ engine = 'cli', files = DEMO_FILES, opts = {} } = {}) {
  const dir = makeRepo(files);
  process.env.FAKE_SCENARIO = 'green';
  process.env.FAKE_COST = '0.1';
  const logs = [];
  try {
    const engineOpts = engine === 'sdk' ? { engine: 'sdk', sdkModule: fakeSdk } : { engine: 'cli', claudeBin: FAKE_CLAUDE };
    const s = await run('A 20-person machine shop: we buy aluminum bar, machine brackets, ship UPS.', { cwd: dir, log: (l) => logs.push(l), ...engineOpts, ...opts });
    const callsFile = engine === 'sdk' ? 'fake-sdk-calls.json' : 'fake-calls.json';
    const calls = JSON.parse(read(dir, `.lightsout/state/${callsFile}`));
    return { dir, s, calls, logs };
  } catch (err) {
    cleanup(dir);
    throw err;
  }
}

test('run --blueprint erp: prompts name the skill, the ops server is added and smoke-checked, then green', async () => {
  const { dir, s, calls, logs } = await blueprintRun({ opts: { blueprint: 'erp' } });
  try {
    assert.equal(s.exit, EXIT.GREEN, s.outcome);
    assert.equal(s.blueprint, 'erp');
    assert.deepEqual(calls.map((c) => c.stage), ['plan', 'build', 'ship']);
    assert.equal(calls[0].blueprint, SKILL);
    assert.equal(calls[1].blueprint, SKILL);
    for (const f of ['server.mjs', 'tools.mjs', 'adapter.mjs', 'schema.mjs', 'smoke.mjs', 'README.md']) assert.ok(exists(dir, `ops/mcp/${f}`), f);
    assert.deepEqual(JSON.parse(read(dir, '.mcp.json')).mcpServers[OPS_SERVER_NAME].args, ['ops/mcp/server.mjs']);
    const checks = loadConfig(dir).checks;
    assert.deepEqual(checks.map((c) => c.name), ['test', 'mcp-smoke']);
    assert.deepEqual(s.rounds[1].checks, [{ name: 'test', ok: true, skipped: false }, { name: 'mcp-smoke', ok: true, skipped: false }]);
    // The harness committed the template before the build round, on the run's branch.
    assert.match(gitOut(dir, 'log', '--format=%s'), /add the erp blueprint's MCP ops server and smoke check/);
    assert.equal(gitOut(dir, 'status', '--porcelain', '--', 'ops', '.mcp.json'), '');
    assert.match(logs.join('\n'), /blueprint: erp/);
    assert.match(read(dir, `.lightsout/runs/${s.id}/report.md`), /Blueprint:\*\* erp/);
  } finally {
    cleanup(dir);
  }
});

test('run with "blueprint" in the config and the SDK engine; an existing ops server is never overwritten', async () => {
  const files = { ...DEMO_FILES, 'ops/mcp/server.mjs': await fs.promises.readFile(path.join(getBlueprint('erp').dir, '..', '..', 'templates', 'mcp-ops', 'server.mjs'), 'utf8') };
  for (const f of ['tools.mjs', 'adapter.mjs', 'schema.mjs']) files[`ops/mcp/${f}`] = fs.readFileSync(path.join(getBlueprint('erp').dir, '..', '..', 'templates', 'mcp-ops', f), 'utf8');
  files['ops/mcp/NOTES.md'] = 'mine\n';
  files['.lightsout/config.json'] = JSON.stringify({ blueprint: 'erp', checks: [{ name: 'test', cmd: 'npm test' }] });
  const { dir, s, calls } = await blueprintRun({ engine: 'sdk', files });
  try {
    assert.equal(s.exit, EXIT.GREEN, s.outcome);
    assert.equal(s.engine, 'sdk');
    assert.equal(s.blueprint, 'erp');
    assert.equal(calls[0].blueprint, SKILL);
    assert.equal(read(dir, 'ops/mcp/NOTES.md'), 'mine\n');
    assert.ok(!exists(dir, 'ops/mcp/README.md'), 'the template is copied only when the server is missing');
    // The repo had a config from before blueprints, so the run added them first.
    assert.ok(exists(dir, SKILL));
    assert.ok(loadConfig(dir).checks.some((c) => c.name === 'mcp-smoke'));
  } finally {
    cleanup(dir);
  }
});

test('run: an unknown blueprint stops before anything changes; the CLI lists and shows blueprints', async () => {
  const dir = makeRepo(DEMO_FILES);
  try {
    await assert.rejects(run('x', { cwd: dir, claudeBin: FAKE_CLAUDE, engine: 'cli', blueprint: 'crm', log: silent }), (err) => err.exit === EXIT.SETUP && /No blueprint named "crm"/.test(err.message));
    assert.ok(!exists(dir, '.lightsout'));
    assert.equal(gitOut(dir, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
  } finally {
    cleanup(dir);
  }
  assert.equal(parseArgs(['run', '--blueprint', 'erp', 'a shop']).flags.blueprint, 'erp');
  const out = [];
  const err = [];
  const [log, error] = [console.log, console.error];
  console.log = (m) => out.push(String(m));
  console.error = (m) => err.push(String(m));
  try {
    assert.equal(await main(['blueprint', 'list']), 0);
    assert.equal(await main(['blueprint', 'show', 'erp']), 0);
    assert.equal(await main(['blueprint', 'show', 'crm']), EXIT.SETUP);
    assert.equal(await main(['blueprint', 'nope']), EXIT.SETUP);
  } finally {
    console.log = log;
    console.error = error;
  }
  assert.match(out.join('\n'), /^erp\s+Small-plant ERP/m);
  assert.match(out.join('\n'), /name: lightsout-blueprint-erp/);
  assert.match(out.join('\n'), /MCP ops server: copied to ops\/mcp\//);
  assert.match(err.join('\n'), /No blueprint named "crm"/);
});
