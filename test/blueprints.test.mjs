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
import { listBlueprints, getBlueprint, parseFrontmatter, mergeMcpJson, repoSkillPath, smokeCheck, OPS_SERVER_NAME } from '../src/lib/blueprints.mjs';
import { loadConfig, DEFAULT_CONFIG } from '../harness/hooks/lib/common.mjs';
import * as fakeSdk from './fixtures/fake-sdk.mjs';

const read = (dir, rel) => fs.readFileSync(path.join(dir, rel), 'utf8');
const exists = (dir, rel) => fs.existsSync(path.join(dir, rel));
const gitOut = (dir, ...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
const SKILL = '.claude/lightsout/blueprints/erp/SKILL.md';
const MODULES = ['plant-to-config', 'audit', 'items-units-boms', 'inventory', 'purchasing-receiving', 'production', 'sales-shipping', 'labels', 'invoices'];

test('erp blueprint: valid frontmatter, every module file, each with states, invariants and tests, under 25 KB', () => {
  const all = listBlueprints();
  assert.deepEqual(all.map((b) => b.name), ['erp']);
  const bp = getBlueprint('erp');
  const fm = parseFrontmatter(fs.readFileSync(bp.skillFile, 'utf8'));
  assert.equal(fm.name, 'lightsout-blueprint-erp');
  assert.ok(fm.description.length > 40);
  assert.ok(bp.bytes < 25 * 1024, `${bp.bytes} bytes`);
  const skill = fs.readFileSync(bp.skillFile, 'utf8');
  for (const m of MODULES) {
    const rel = `references/${m}.md`;
    assert.ok(bp.files.includes(rel), rel);
    assert.ok(skill.includes(`(${rel})`), `SKILL.md links ${rel}`);
    const text = fs.readFileSync(path.join(bp.dir, rel), 'utf8');
    assert.match(text, /## Tests/, rel);
    assert.match(text, /`T-[\w-]+`/, rel);
    if (!['plant-to-config', 'audit'].includes(m)) {
      assert.match(text, /## Entities/, rel);
      assert.match(text, /## Invariants/, rel);
    }
  }
  for (const m of ['purchasing-receiving', 'production', 'sales-shipping', 'invoices']) assert.match(fs.readFileSync(path.join(bp.dir, `references/${m}.md`), 'utf8'), /states/i, m);
  assert.match(fs.readFileSync(path.join(bp.dir, 'references/plant-to-config.md'), 'utf8'), /```json[\s\S]*"modules"[\s\S]*"roles"[\s\S]*```/);
  assert.equal(bp.ops.dir, 'ops/mcp');
  assert.equal(bp.ops.tools.length, 11);
  assert.equal(repoSkillPath(bp), SKILL);
  assert.equal(smokeCheck(bp).cmd, `node .claude/lightsout/mcp-smoke.mjs ops/mcp/server.mjs --expect ${bp.ops.tools.join(',')}`);
  assert.throws(() => getBlueprint('crm'), (err) => err.exit === EXIT.SETUP && /blueprint list/.test(err.message));
  assert.equal(DEFAULT_CONFIG.blueprint, null);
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
