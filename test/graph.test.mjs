// The incremental code graph: content hashes, resolved imports, calls, tests and what they cover,
// commits, a time budget with resume, and the edit hook's background worker.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { makeRepo, cleanup, runHookScript, silent, DEMO_FILES } from './helpers.mjs';
import { updateGraph, buildGraph, makeResolver, isTestFile, blastRadius, testsFor, hotSpots, importersOf, moduleOf, GRAPH_VERSION } from '../harness/hooks/lib/graph.mjs';
import { writeJson, readJson, DEFAULT_CONFIG } from '../harness/hooks/lib/common.mjs';
import { syncAll } from '../harness/hooks/lib/graph-sync.mjs';
import { init } from '../src/init.mjs';
import { restore } from '../src/restore.mjs';

const FILES = {
  ...DEMO_FILES,
  'src/payments/client.test.js': "import { chargeCard } from './client.js';\nchargeCard(1);\n",
  'tests/test_orders.py': 'from app.orders import place\n',
  'app/orders.py': 'def place():\n    pass\n',
  'app/__init__.py': '',
  'src/main/java/com/shop/Cart.java': 'package com.shop;\nimport com.shop.util.Money;\npublic class Cart { public void add(Money m) {} }\n',
  'src/main/java/com/shop/util/Money.java': 'package com.shop.util;\npublic class Money {}\n',
  'src/test/java/com/shop/CartTest.java': 'package com.shop;\npublic class CartTest {}\n'
};

test('tests are found in every common layout', () => {
  for (const t of ['src/a.test.js', 'src/a.spec.ts', 'tests/test_x.py', 'pkg/x_test.go', 'src/test/java/a/FooTest.java', '__tests__/x.js', 'test.js', 'spec/models/user_spec.rb', 'FooTests.cs']) assert.ok(isTestFile(t), t);
  for (const f of ['src/attest.js', 'src/contest/a.js', 'src/latest.py', 'src/testimony.go', 'src/Testing.java']) assert.ok(!isTestFile(f), f);
  assert.equal(moduleOf('src/payments/client.js'), 'src/payments');
  assert.equal(moduleOf('a/b/c/d.js', 2), 'a/b');
  assert.equal(moduleOf('top.js'), '.');
});

test('the resolver maps imports to files for JS, Python, Java and C', () => {
  const r = makeResolver(['src/order.js', 'src/payments/client.js', 'src/lib/index.ts', 'app/orders.py', 'app/__init__.py', 'src/main/java/com/shop/util/Money.java', 'inc/util.h', 'src/x.c']);
  assert.deepEqual(r('src/order.js', 'js', './payments/client.js'), ['src/payments/client.js']);
  assert.deepEqual(r('src/order.js', 'js', './payments/client'), ['src/payments/client.js']);
  assert.deepEqual(r('src/order.js', 'js', './lib'), ['src/lib/index.ts']);
  assert.deepEqual(r('src/order.js', 'js', 'react'), []);
  assert.deepEqual(r('tests/test_orders.py', 'py', 'app.orders'), ['app/orders.py']);
  assert.deepEqual(r('app/orders.py', 'py', 'app'), ['app/__init__.py']);
  assert.deepEqual(r('x.java', 'java', 'com.shop.util.Money'), ['src/main/java/com/shop/util/Money.java']);
  assert.deepEqual(r('src/x.c', 'c', 'util.h'), ['inc/util.h']);
});

test('graph v2: deps, calls, covers, commits; hot spots, blast radius and tests from it', () => {
  const dir = makeRepo(FILES);
  try {
    const g = buildGraph(dir, DEFAULT_CONFIG);
    assert.equal(g.version, GRAPH_VERSION);
    const order = g.files['src/order.js'];
    assert.deepEqual(order.deps, ['src/payments/client.js']);
    assert.deepEqual(order.calls['src/payments/client.js'], ['PaymentsClient', 'charge']);
    assert.ok(g.files['src/payments/client.test.js'].test);
    assert.deepEqual(g.files['src/payments/client.test.js'].covers, ['src/payments/client.js']);
    assert.deepEqual(g.files['tests/test_orders.py'].covers, ['app/orders.py']);
    assert.ok(g.files['src/test/java/com/shop/CartTest.java'].covers.includes('src/main/java/com/shop/Cart.java'), 'FooTest covers Foo by name');
    assert.deepEqual(g.files['src/main/java/com/shop/Cart.java'].deps, ['src/main/java/com/shop/util/Money.java']);
    assert.equal(g.history.length, 1);
    assert.ok(!('author' in g.history[0]), 'no author data is kept');
    assert.deepEqual(importersOf(g, 'src/payments/client.js'), ['src/order.js', 'src/payments/client.test.js']);
    assert.deepEqual(testsFor(g, ['src/payments/client.js']), ['src/payments/client.test.js']);
    const blast = blastRadius(g, ['src/main/java/com/shop/util/Money.java']);
    assert.ok(blast.some((b) => b.file === 'src/main/java/com/shop/Cart.java' && b.hops === 1));
    assert.ok(hotSpots(g, 5).byFanIn[0].fanIn >= 1);
  } finally {
    cleanup(dir);
  }
});

test('updates are incremental: unchanged files are reused, changed and removed ones are reported', () => {
  const dir = makeRepo(FILES);
  try {
    const first = updateGraph(dir, DEFAULT_CONFIG);
    writeJson(path.join(dir, '.lightsout/graph.json'), first.graph);
    assert.ok(first.changed.length >= 8);
    const again = updateGraph(dir, DEFAULT_CONFIG);
    assert.deepEqual(again.changed, []);
    assert.deepEqual(again.removed, []);
    fs.writeFileSync(path.join(dir, 'src/order.js'), "import { PaymentsClient } from './payments/client.js';\nexport function placeOrder(o) {}\nexport function cancelOrder() {}\n");
    fs.rmSync(path.join(dir, 'app/orders.py'));
    const third = updateGraph(dir, DEFAULT_CONFIG);
    assert.deepEqual(third.changed, ['src/order.js']);
    assert.deepEqual(third.removed, ['app/orders.py']);
    assert.ok(third.graph.files['src/order.js'].symbols.includes('cancelOrder'));
    // A touch without a content change: re-hashed, not re-parsed.
    writeJson(path.join(dir, '.lightsout/graph.json'), third.graph);
    const t = new Date(Date.now() + 5000);
    fs.utimesSync(path.join(dir, 'src/order.js'), t, t);
    assert.deepEqual(updateGraph(dir, DEFAULT_CONFIG).changed, []);
  } finally {
    cleanup(dir);
  }
});

test('a time budget stops early with a cursor, and the next update resumes until done', () => {
  const files = { ...FILES };
  for (let i = 0; i < 40; i++) files[`src/gen/m${i}.js`] = `export function f${i}() {}\n`;
  const dir = makeRepo(files);
  try {
    const r = updateGraph(dir, DEFAULT_CONFIG, { budgetMs: -1 });
    assert.ok(r.partial);
    assert.ok(r.graph.cursor);
    writeJson(path.join(dir, '.lightsout/graph.json'), r.graph);
    let g = r.graph;
    for (let i = 0; i < 5 && g.partial; i++) {
      g = updateGraph(dir, DEFAULT_CONFIG, { budgetMs: 10000 }).graph;
      writeJson(path.join(dir, '.lightsout/graph.json'), g);
    }
    assert.ok(!g.partial);
    assert.equal(Object.keys(g.files).length, Object.keys(files).filter((f) => /\.(js|py|java)$/.test(f)).length);
  } finally {
    cleanup(dir);
  }
});

test('`only` re-reads just the named files (the edit hook path)', () => {
  const dir = makeRepo(FILES);
  try {
    writeJson(path.join(dir, '.lightsout/graph.json'), updateGraph(dir, DEFAULT_CONFIG).graph);
    fs.writeFileSync(path.join(dir, 'src/new.js'), "import { placeOrder } from './order.js';\nplaceOrder({});\n");
    const r = updateGraph(dir, DEFAULT_CONFIG, { only: ['src/new.js'] });
    assert.deepEqual(r.changed, ['src/new.js']);
    assert.deepEqual(r.graph.files['src/new.js'].calls, { 'src/order.js': ['placeOrder'] });
  } finally {
    cleanup(dir);
  }
});

test('edit hook queues the file and returns at once; the worker syncs it into graph.json', async () => {
  const dir = makeRepo(DEMO_FILES);
  try {
    init({ cwd: dir, log: silent });
    const H = path.join(dir, '.claude/lightsout/hooks');
    fs.writeFileSync(path.join(dir, 'src/added.js'), 'export function addedThing() {}\n');
    const t0 = Date.now();
    const r = await runHookScript(path.join(H, 'graph-update.mjs'), { tool_name: 'Write', tool_input: { file_path: path.join(dir, 'src/added.js') } }, { cwd: dir, env: { LIGHTSOUT_GRAPH_WORKER: '0' } });
    assert.equal(r.code, 0);
    assert.equal(r.stdout, '', 'the hook prints nothing');
    assert.ok(Date.now() - t0 < 5000);
    assert.equal(fs.readFileSync(path.join(dir, '.lightsout/state/graph-queue.txt'), 'utf8').trim(), 'src/added.js');
    const w = spawnSync(process.execPath, [path.join(H, 'graph-worker.mjs'), dir], { env: { ...process.env, LIGHTSOUT_DEBOUNCE_MS: '0' }, encoding: 'utf8' });
    assert.equal(w.status, 0, w.stderr);
    const g = readJson(path.join(dir, '.lightsout/graph.json'), null);
    assert.ok(g.files['src/added.js'].symbols.includes('addedThing'));
    const st = readJson(path.join(dir, '.lightsout/state/graph-sync.json'), null);
    assert.equal(st.backend, 'graph.json');
    assert.equal(st.reason, 'edit');
    assert.ok(!fs.existsSync(path.join(dir, '.lightsout/state/graph-queue.txt')), 'queue taken');
    assert.ok(!fs.existsSync(path.join(dir, '.lightsout/state/graph-worker.lock')), 'lock released');
  } finally {
    cleanup(dir);
  }
});

test('syncAll with no Neo4j keeps graph.json current and logs the activity', async () => {
  const dir = makeRepo(DEMO_FILES);
  try {
    const st = await syncAll(dir, DEFAULT_CONFIG, { reason: 'test' });
    assert.equal(st.backend, 'graph.json');
    assert.ok(st.files >= 3);
    assert.ok(fs.readFileSync(path.join(dir, '.lightsout/state/activity.jsonl'), 'utf8').includes('"reason":"test"'));
    execFileSync('git', ['status'], { cwd: dir });
  } finally {
    cleanup(dir);
  }
});

test('init adds the edit hook, the Neo4j skill and the saved queries; restore takes them out', () => {
  const dir = makeRepo(DEMO_FILES);
  try {
    init({ cwd: dir, log: silent });
    for (const rel of ['.claude/lightsout/hooks/graph-update.mjs', '.claude/lightsout/hooks/graph-worker.mjs', '.claude/lightsout/hooks/lib/neo4j.mjs', '.claude/lightsout/hooks/lib/graph-sync.mjs', '.claude/skills/lightsout-neo4j/SKILL.md', '.claude/lightsout/neo4j/queries.cypher']) assert.ok(fs.existsSync(path.join(dir, rel)), rel);
    const settings = JSON.parse(fs.readFileSync(path.join(dir, '.claude/settings.json'), 'utf8'));
    const post = settings.hooks.PostToolUse[0];
    assert.equal(post.matcher, 'Edit|Write|MultiEdit|NotebookEdit');
    assert.match(post.hooks[0].args[0], /graph-update\.mjs$/);
    assert.match(fs.readFileSync(path.join(dir, '.claude/skills/lightsout-neo4j/SKILL.md'), 'utf8'), /never to print|Never read, print/);
    restore({ log: silent, cwd: dir });
    assert.ok(!fs.existsSync(path.join(dir, '.claude/skills/lightsout-neo4j/SKILL.md')));
    assert.ok(!fs.existsSync(path.join(dir, '.claude/lightsout/neo4j/queries.cypher')));
  } finally {
    cleanup(dir);
  }
});
