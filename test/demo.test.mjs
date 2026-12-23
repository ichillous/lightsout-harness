// `lightsout-harness demo`: the copy step, the --build hand-off to the factory, and the example's
// promises (its config fits the paragraph, its ops server is the template, its .mcp.json is ours).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { ROOT, FAKE_CLAUDE, cleanup } from './helpers.mjs';
import { demo, freshDir, buildRequest, copyExample, EXAMPLES_DIR } from '../src/demo.mjs';
import { mergeMcpJson } from '../src/lib/blueprints.mjs';
import { validateConfig, matches } from '../examples/machine-shop/app/config.mjs';

const EX = path.join(EXAMPLES_DIR, 'machine-shop');
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lightsout-demo-')));
const quiet = () => {};

test('demo: copies the example to a fresh folder and runs the day there', async () => {
  const cwd = tmp();
  try {
    const calls = [];
    const fake = async (o) => (calls.push(o), { ok: true, result: { changes: 16, steps: 21 }, pids: {} });
    const lines = [];
    {
      const r = await demo('machine-shop', { cwd, log: (l) => lines.push(l), runDemoImpl: fake });
      assert.equal(r.exit, 0);
      assert.equal(r.dir, path.join(cwd, 'machine-shop-demo'));
      for (const f of ['plant.md', 'erp.config.json', '.mcp.json', 'package.json', 'app/server.mjs', 'app/erp.mjs', 'demo/run-demo.mjs', 'ops/mcp/server.mjs', 'ops/mcp/adapter.mjs', 'test/app.test.mjs']) assert.ok(fs.existsSync(path.join(r.dir, f)), f);
      assert.equal(fs.existsSync(path.join(r.dir, 'data')), false);
      assert.equal(calls.length, 1);
      assert.equal(calls[0].dir, r.dir);
      assert.equal(calls[0].serve, false);
      assert.match(lines.join('\n'), /Claude made 16 changes over MCP in 21 tool calls/);
      // A second run gets its own folder.
      const again = await demo('machine-shop', { cwd, log: quiet, runDemoImpl: fake });
      assert.equal(again.dir, path.join(cwd, 'machine-shop-demo-2'));
    }
    // A failed day is exit 1, with the reason.
    const failed = await demo('machine-shop', { cwd, log: (l) => lines.push(l), runDemoImpl: async () => ({ ok: false, error: 'boom' }) });
    assert.equal(failed.exit, 1);
    assert.match(lines.at(-1), /The demo stopped: boom/);
  } finally {
    cleanup(cwd);
  }
});

test('demo: the copy skips demo data, installed packages and .env files', () => {
  const src = tmp();
  const dest = tmp();
  try {
    for (const f of ['plant.md', 'app/server.mjs', 'data/erp.json', 'node_modules/x/index.js', '.env', 'app/.env.local', 'data.md']) {
      fs.mkdirSync(path.dirname(path.join(src, f)), { recursive: true });
      fs.writeFileSync(path.join(src, f), 'x');
    }
    assert.deepEqual(copyExample(src, dest).sort(), ['app/server.mjs', 'data.md', 'plant.md']);
    assert.deepEqual(copyExample(src, tmp(), { only: ['plant.md'] }), ['plant.md']);
    assert.equal(fs.existsSync(path.join(dest, 'data')), false);
  } finally {
    cleanup(src);
    cleanup(dest);
  }
});

test('demo: refuses an unknown demo and a folder that is not empty', async () => {
  const cwd = tmp();
  try {
    await assert.rejects(demo('bakery', { cwd, log: quiet }), (e) => e.exit === 3 && /No demo named "bakery"\. Demos: machine-shop/.test(e.message));
    fs.mkdirSync(path.join(cwd, 'full'));
    fs.writeFileSync(path.join(cwd, 'full', 'x.txt'), 'x');
    await assert.rejects(demo('machine-shop', { cwd, dir: 'full', log: quiet }), (e) => e.exit === 3 && /not empty/.test(e.message));
    assert.equal(freshDir(cwd, 'full'), path.join(cwd, 'full-2'));
  } finally {
    cleanup(cwd);
  }
});

test('demo --build: a new git repo with only plant.md, handed to run --blueprint erp', async () => {
  const cwd = tmp();
  try {
    const calls = [];
    const r = await demo('machine-shop', { cwd, build: true, usd: 5, minutes: 30, log: quiet, runImpl: async (request, opts) => (calls.push({ request, opts }), { exit: 0 }) });
    assert.equal(r.exit, 0);
    assert.equal(r.dir, path.join(cwd, 'machine-shop-demo-build'));
    const tracked = execFileSync('git', ['ls-files'], { cwd: r.dir, encoding: 'utf8' }).trim().split('\n');
    assert.deepEqual(tracked, ['plant.md']);
    assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: r.dir, encoding: 'utf8' }).trim(), '');
    assert.equal(calls.length, 1);
    const { request, opts } = calls[0];
    assert.equal(opts.cwd, r.dir);
    assert.equal(opts.blueprint, 'erp');
    assert.equal(opts.ship, 'none', 'a demo repo has no remote, so it never tries to open a pull request');
    assert.equal(opts.usd, 5);
    assert.equal(opts.minutes, 30);
    const plant = fs.readFileSync(path.join(EX, 'plant.md'), 'utf8').trim();
    assert.ok(request.includes(plant));
    assert.equal(request, buildRequest(plant));
    assert.match(request, /erp\.config\.json/);
    assert.match(request, /ops\/mcp\/README\.md/);
  } finally {
    cleanup(cwd);
  }
});

test('demo --build through the real factory loop (a fake claude, no network): the erp blueprint is used', async () => {
  const cwd = tmp();
  process.env.FAKE_SCENARIO = 'propose';
  process.env.FAKE_COST = '0.01';
  try {
    const r = await demo('machine-shop', { cwd, build: true, rounds: 1, engine: 'cli', claudeBin: FAKE_CLAUDE, log: quiet });
    const s = r.summary;
    assert.equal(s.blueprint, 'erp');
    assert.equal(s.ship, 'none');
    const calls = JSON.parse(fs.readFileSync(path.join(r.dir, '.lightsout', 'state', 'fake-calls.json'), 'utf8'));
    assert.deepEqual(calls.map((c) => c.stage), ['plan', 'build']);
    assert.equal(calls[0].blueprint, '.claude/lightsout/blueprints/erp/SKILL.md');
    for (const f of ['ops/mcp/server.mjs', '.mcp.json', '.claude/lightsout/blueprints/erp/SKILL.md']) assert.ok(fs.existsSync(path.join(r.dir, f)), f);
    // The fake builds nothing, so the proposed test check stays red; the MCP smoke check passes.
    assert.equal(r.exit, 1);
    assert.deepEqual(s.rounds[1].checks.map((c) => `${c.name}:${c.ok}`), ['test:false', 'mcp-smoke:true']);
  } finally {
    delete process.env.FAKE_SCENARIO;
    delete process.env.FAKE_COST;
    cleanup(cwd);
  }
});

test('demo CLI: listed in help, "demo list" names the demos, bad flags exit 3', () => {
  const cli = path.join(ROOT, 'bin', 'lightsout-harness.js');
  const help = spawnSync(process.execPath, [cli, '--help'], { encoding: 'utf8' });
  assert.match(help.stdout, /demo machine-shop \[--serve\]/);
  assert.match(help.stdout, /demo machine-shop --build/);
  const list = spawnSync(process.execPath, [cli, 'demo', 'list'], { encoding: 'utf8' });
  assert.equal(list.status, 0);
  assert.match(list.stdout, /machine-shop +A 20-person machine shop/);
  const bad = spawnSync(process.execPath, [cli, 'demo', 'machine-shop', '--engine', 'telepathy'], { encoding: 'utf8' });
  assert.equal(bad.status, 3);
  assert.match(bad.stderr, /--engine must be one of/);
});

test('example: the config is what the plant-to-config guide makes of plant.md', () => {
  const plant = fs.readFileSync(path.join(EX, 'plant.md'), 'utf8');
  const raw = JSON.parse(fs.readFileSync(path.join(EX, 'erp.config.json'), 'utf8'));
  const { config, problems } = validateConfig(raw);
  assert.deepEqual(problems, []);
  assert.equal(plant.trim().split('\n').length, 1, 'the plant is one paragraph');
  assert.match(plant, /20-person/);
  // Each thing the owner said shows up in the config, as the guide's table says.
  assert.match(plant, /UPS/);
  assert.deepEqual(config.shipping.carriers, ['UPS']);
  assert.match(plant, /4x6 labels on Zebra/);
  assert.equal(config.labels.size, '4x6');
  assert.equal(config.labels.format, 'zpl');
  assert.equal(config.labels.dpi, 203, 'Zebra default when the dpi is not said');
  assert.deepEqual(config.labels.printers, ['receiving', 'shipping']);
  assert.match(plant, /Net 30 with no sales tax/);
  assert.equal(config.invoices.terms, 'NET30');
  assert.equal(config.invoices.taxRatePct, 0);
  assert.match(plant, /12-foot bars and cut it by the inch/);
  assert.ok(config.units.conversions.some((c) => c.from === 'bar' && c.to === 'in' && c.factor === 144));
  assert.match(plant, /box of 100/);
  assert.ok(config.units.conversions.some((c) => c.from === 'box' && c.factor === 100));
  assert.match(plant, /heat lot/);
  for (const sku of ['AL6061-BAR-1.0', 'STL4140-BAR-1.5', 'AERO-PIN-200']) assert.ok(matches(config.inventory.tracking.lot, sku), sku);
  assert.match(plant, /QA hold shelf/);
  assert.ok(config.inventory.locations.some((l) => l.code === 'QA-HOLD' && l.type === 'hold'));
  assert.ok(matches(config.receiving.inspect, 'AL6061-BAR-1.0') && matches(config.receiving.inspect, 'STL4140-BAR-1.5'));
  assert.deepEqual(config.production.workCenters, ['SAW', 'MILL', 'LATHE', 'DEBURR', 'INSPECT']);
  assert.equal(config.receiving.overReceiptTolerancePct, 0, 'not said, so the safe default');
  assert.equal(config.inventory.allowNegative, false);
  assert.ok(Object.values(config.modules).every(Boolean));
  for (const r of ['owner', 'office', 'receiver', 'operator', 'ops-agent']) assert.ok(config.roles[r], r);
});

test('example: ops/mcp is the template unchanged and .mcp.json is what init would write', () => {
  const tpl = path.join(ROOT, 'harness', 'templates', 'mcp-ops');
  assert.deepEqual(fs.readdirSync(path.join(EX, 'ops', 'mcp')).sort(), fs.readdirSync(tpl).sort());
  for (const f of fs.readdirSync(tpl)) assert.equal(fs.readFileSync(path.join(EX, 'ops', 'mcp', f), 'utf8'), fs.readFileSync(path.join(tpl, f), 'utf8'), f);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(EX, '.mcp.json'), 'utf8')), mergeMcpJson({}, 'ops/mcp'));
  // The app serves every route the http adapter calls.
  const readme = fs.readFileSync(path.join(tpl, 'README.md'), 'utf8');
  const server = fs.readFileSync(path.join(EX, 'app', 'server.mjs'), 'utf8');
  for (const [, method, route] of readme.matchAll(/`(GET|POST) (\/[^?`]+)/g)) {
    const pattern = route.replace(/\{(\w+)\}/g, ':$1');
    assert.match(server, new RegExp(`\\['${method}', '${pattern.replace(/[/.-]/g, '\\$&')}'`), `${method} ${route}`);
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.ok(pkg.files.includes('examples/'), 'the demo ships in the npm package');
});
