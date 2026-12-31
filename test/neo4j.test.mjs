// Neo4j without Neo4j: the client against a fake HTTP Query API, incremental sync, secret handling,
// the install planner for every OS, `graph up` with a fake Docker, and the hooks failing open.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import util from 'node:util';
import { execFileSync } from 'node:child_process';
import { makeRepo, cleanup, runHookScript, silent, DEMO_FILES } from './helpers.mjs';
import { fakeNeo4j } from './fixtures/fake-neo4j.mjs';
import { createClient, writeNeo4jSettings, readNeo4jSettings, secretsPath, neo4jFor, recentlyDown, markDown, withBudget } from '../harness/hooks/lib/neo4j.mjs';
import { syncToNeo4j, syncAll, planSync, SCHEMA, syncStatePath } from '../harness/hooks/lib/graph-sync.mjs';
import { buildGraph, graphPath } from '../harness/hooks/lib/graph.mjs';
import { buildContextAsync } from '../harness/hooks/lib/context.mjs';
import { DEFAULT_CONFIG, writeJson, loadConfig } from '../harness/hooks/lib/common.mjs';
import { judge } from '../harness/hooks/lib/guard.mjs';
import { planNeo4jInstall, dockerRunArgs, nativeConf, generatePassword, defaultPorts, repoSlug, graphUp, graphStatus, graphDown } from '../src/lib/neo4j-setup.mjs';
import { planSetup } from '../src/setup.mjs';
import { init } from '../src/init.mjs';

const PW = 'test-password-123';

test('client: Basic auth, rows as objects, errors by kind, and the password never shows', async () => {
  const neo = await fakeNeo4j({ password: PW, rules: [(s) => (/RETURN 'x'/.test(s) ? { fields: ['a', 'b'], values: [[1, 'x'], [2, { elementId: '4:1', labels: ['File'], properties: { path: 'a.js' } }]] } : null), (s) => (/BROKEN/.test(s) ? { error: { code: 'Neo.ClientError.Statement.SyntaxError', message: 'Invalid input' } } : null)] });
  try {
    const c = createClient({ url: neo.url, password: PW });
    assert.ok(await c.ping());
    const r = await c.run("RETURN 'x'", { p: 1 });
    assert.deepEqual(r.rows, [{ a: 1, b: 'x' }, { a: 2, b: { path: 'a.js' } }]);
    assert.deepEqual(neo.calls.at(-1), { db: 'neo4j', statement: "RETURN 'x'", parameters: { p: 1 } });
    await assert.rejects(c.run('BROKEN'), (e) => e.kind === 'query' && /SyntaxError/.test(e.message));
    const bad = createClient({ url: neo.url, password: 'wrong-one' });
    await assert.rejects(bad.ping(), (e) => e.kind === 'auth');
    for (const shown of [util.inspect(c), JSON.stringify(c), String(Object.keys(c))]) assert.ok(!shown.includes(PW), shown);
  } finally {
    await neo.close();
  }
  const slow = await fakeNeo4j({ password: PW, delayMs: 500 });
  try {
    await assert.rejects(createClient({ url: slow.url, password: PW, timeoutMs: 50 }).ping(), (e) => e.kind === 'timeout');
  } finally {
    await slow.close();
  }
  // Headers arrive, then the body stalls: still a timeout, not a hang.
  const stallFetch = async (_url, { signal }) => ({
    status: 200,
    text: () => new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }))
  });
  const neverFetch = async () => ({ status: 200, text: () => new Promise(() => {}) });
  for (const fetchImpl of [stallFetch, neverFetch]) {
    const t0 = Date.now();
    await assert.rejects(createClient({ url: 'http://127.0.0.1:1', password: PW, timeoutMs: 100, fetchImpl }).ping(), (e) => e.kind === 'timeout');
    assert.ok(Date.now() - t0 < 2000, 'a stalled body times out on time');
  }
  // Nothing listens there: 'down' (or 'timeout' where the OS retries the connection, as Windows does).
  await assert.rejects(createClient({ url: 'http://127.0.0.1:9', password: PW, timeoutMs: 3000 }).ping(), (e) => ['down', 'timeout'].includes(e.kind) && !e.message.includes(PW));
});

test('secrets: stored only in .lightsout/secrets, owner-only, gitignored, and agents are kept out', () => {
  const dir = makeRepo(DEMO_FILES);
  try {
    init({ cwd: dir, log: silent });
    writeNeo4jSettings(dir, { url: 'http://127.0.0.1:20000', user: 'neo4j', password: PW, database: 'neo4j' });
    assert.equal(readNeo4jSettings(dir).password, PW);
    if (process.platform !== 'win32') assert.equal(fs.statSync(secretsPath(dir)).mode & 0o777, 0o600);
    assert.equal(fs.readFileSync(path.join(dir, '.lightsout/secrets/.gitignore'), 'utf8').trim().split('\n').pop(), '*');
    assert.ok(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8').includes('.lightsout/secrets/'));
    execFileSync('git', ['check-ignore', '-q', '.lightsout/secrets/neo4j.json'], { cwd: dir });
    execFileSync('git', ['add', '-A'], { cwd: dir });
    assert.ok(!execFileSync('git', ['diff', '--cached', '--name-only'], { cwd: dir, encoding: 'utf8' }).includes('secrets'), 'never staged');
    assert.equal(judge('Read', { file_path: path.join(dir, '.lightsout/secrets/neo4j.json') }).decision, 'deny');
    assert.equal(judge('Bash', { command: 'cat .lightsout/secrets/neo4j.json' }).decision, 'deny');
    assert.equal(judge('Bash', { command: 'type .lightsout\\secrets\\neo4j.json' }).decision, 'deny');
    assert.equal(judge('Bash', { command: 'npx lightsout-harness graph status' }).decision, 'allow');
    assert.ok(JSON.parse(fs.readFileSync(path.join(dir, '.claude/settings.json'), 'utf8')).permissions.deny.includes('Read(./.lightsout/secrets/**)'));
  } finally {
    cleanup(dir);
  }
});

test('passwords are strong and random; ports are stable per repo and local only', () => {
  const a = generatePassword();
  assert.equal(a.length, 32);
  assert.notEqual(a, generatePassword());
  assert.match(a, /^[A-Za-z0-9_-]+$/);
  const dir = makeRepo({});
  try {
    assert.deepEqual(defaultPorts(dir), defaultPorts(dir));
    assert.ok(defaultPorts(dir).http >= 20000 && defaultPorts(dir).bolt < 24000);
    assert.match(repoSlug(dir), /^[a-z0-9-]+-[0-9a-f]{8}$/);
  } finally {
    cleanup(dir);
  }
  const args = dockerRunArgs({ name: 'n', volume: 'v', ports: { http: 20000, bolt: 20001 }, image: 'neo4j:2026-community', heap: '1G', pagecache: '512M', envFile: '/x/neo4j.env' });
  assert.ok(args.includes('127.0.0.1:20000:7474'));
  assert.ok(args.includes('127.0.0.1:20001:7687'));
  assert.ok(!args.some((x) => /^\d+:\d+$/.test(x) || x.startsWith('0.0.0.0')), 'never bound to every interface');
  assert.ok(args.includes('NEO4J_server_memory_heap_max__size=1G'));
  assert.ok(!args.some((x) => x.includes('NEO4J_AUTH')), 'the password goes in through the env file');
  assert.equal(args.at(-1), 'neo4j:2026-community');
  const conf = nativeConf({ home: path.join('C:', 'h'), ports: { http: 20000, bolt: 20001 }, heap: '1G', pagecache: '512M' });
  assert.match(conf, /server\.default_listen_address=127\.0\.0\.1/);
  assert.match(conf, /server\.http\.listen_address=127\.0\.0\.1:20000/);
  assert.ok(!conf.includes('\\'), 'forward slashes in paths, on Windows too');
});

test('install plan per OS: Docker first, then Homebrew, apt/yum, or Java + the server zip', () => {
  for (const os of ['mac', 'linux', 'windows']) {
    const p = planNeo4jInstall({ os, pm: null, docker: 'running' });
    assert.equal(p.method, 'docker');
    assert.equal(p.action, 'present');
  }
  assert.equal(planNeo4jInstall({ os: 'mac', pm: 'brew' }).cmd, 'brew install neo4j');
  assert.equal(planNeo4jInstall({ os: 'mac', pm: null }).action, 'manual');
  const apt = planNeo4jInstall({ os: 'linux', pm: 'apt', sudo: 'sudo ' });
  assert.match(apt.cmd, /neotechnology\.gpg\.key/);
  assert.match(apt.cmd, /signed-by=\/etc\/apt\/keyrings\/neotechnology\.gpg\] https:\/\/debian\.neo4j\.com stable latest/);
  assert.match(apt.cmd, /sudo apt-get install -y neo4j$/);
  assert.match(planNeo4jInstall({ os: 'linux', pm: 'dnf', sudo: '' }).cmd, /baseurl=https:\/\/yum\.neo4j\.com\/stable\/latest/);
  const nosudo = planNeo4jInstall({ os: 'linux', pm: 'apt', sudoOk: false, docker: 'installed' });
  assert.equal(nosudo.action, 'manual');
  assert.match(nosudo.note, /Run this yourself .*apt-get install -y neo4j.*start Docker/);
  assert.equal(planNeo4jInstall({ os: 'linux', pm: 'pacman' }).action, 'manual');
  const winJava = planNeo4jInstall({ os: 'windows', pm: 'winget', java: 21 });
  assert.equal(winJava.shell, 'powershell');
  assert.match(winJava.cmd, /neo4j-community-\$v-windows\.zip/);
  assert.ok(!winJava.cmd.includes('OpenJDK'));
  assert.match(planNeo4jInstall({ os: 'windows', pm: 'winget', java: 17 }).cmd, /Microsoft\.OpenJDK\.21/);
  assert.equal(planNeo4jInstall({ os: 'windows', pm: null }).action, 'manual');
  assert.equal(planNeo4jInstall({ os: 'linux', pm: 'apt', present: true }).action, 'present');
  // Neo4j is part of the default (core) setup now, and optional: a missing Neo4j never fails setup.
  const core = planSetup({ os: 'mac', pm: 'brew', profile: 'core', present: {} }).find((s) => s.id === 'neo4j');
  assert.equal(core.cmd, 'brew install neo4j');
  assert.equal(core.optional, true);
  assert.equal(planSetup({ os: 'linux', pm: 'apt', present: {}, docker: 'running' }).find((s) => s.id === 'neo4j').action, 'present');
});

/** A fake `docker`: `run` reads the env file the way Docker does, so the fake database gets that password. */
function fakeDocker({ running = true, exists = false, dbPassword = null } = {}) {
  const calls = [];
  const state = { exists, envSeen: null, dbPassword };
  const exec = (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd !== 'docker') return { status: 127, stdout: '', stderr: '' };
    if (args[0] === 'info') return running ? { status: 0, stdout: '27.0.1\n', stderr: '' } : { status: 1, stdout: '', stderr: 'Cannot connect' };
    if (args[0] === '--version') return { status: 0, stdout: 'Docker version 27', stderr: '' };
    if (args[0] === 'rm' || (args[0] === 'volume' && args[1] === 'rm')) {
      state.exists = false;
      state.dbPassword = null;
      return { status: 0, stdout: '', stderr: '' };
    }
    if (args[0] === 'inspect') return state.exists ? { status: 0, stdout: 'true\n', stderr: '' } : { status: 1, stdout: '', stderr: 'No such object' };
    if (args[0] === 'run') {
      const f = args[args.indexOf('--env-file') + 1];
      state.envSeen = fs.readFileSync(f, 'utf8');
      state.dbPassword = state.envSeen.trim().split('/').slice(1).join('/');
      state.exists = true;
      return { status: 0, stdout: 'abc123\n', stderr: '' };
    }
    return { status: 0, stdout: '', stderr: '' };
  };
  return { exec, calls, state };
}

test('graph up with Docker: one local container, password only in the secrets file, schema and first sync', async () => {
  const dir = makeRepo(DEMO_FILES);
  const docker = fakeDocker();
  let neo = null;
  const logs = [];
  try {
    init({ cwd: dir, log: silent });
    // The fake Neo4j holds the password the fake container was started with.
    neo = await fakeNeo4j({ password: () => docker.state.dbPassword });
    const fetchImpl = undefined;
    const up = await graphUp(dir, { exec: docker.exec, fetchImpl, ports: { http: neo.port, bolt: neo.port + 1 }, log: (l) => logs.push(l), onPath: () => false, waitMs: 5000, poll: 50 });
    assert.ok(up.ok, logs.join('\n'));
    assert.equal(up.method, 'docker');
    const s = readNeo4jSettings(dir);
    assert.equal(s.method, 'docker');
    assert.equal(s.password.length, 32);
    assert.match(docker.state.envSeen, /^NEO4J_AUTH=neo4j\//);
    assert.ok(!fs.readdirSync(path.join(dir, '.lightsout/secrets')).some((f) => f.endsWith('.env')), 'the env file is deleted after docker run');
    const flat = docker.calls.flat().join(' ');
    assert.ok(!flat.includes(s.password), 'the password is never on a command line');
    assert.ok(!logs.join('\n').includes(s.password), 'the password is never logged');
    const run = docker.calls.find((c) => c[1] === 'run');
    assert.ok(run.includes(`127.0.0.1:${neo.port}:7474`));
    // Now sync through it.
    const st = await syncAll(dir, loadConfig(dir), { client: up.client, reason: 'test' });
    assert.equal(st.backend, 'neo4j');
    for (const s2 of SCHEMA) assert.ok(neo.calls.some((c) => c.statement === s2), s2);
    assert.ok(neo.calls.some((c) => /MERGE \(f:File \{path: r\.path\}\)/.test(c.statement)));
    const statusLogs = [];
    const status = await graphStatus(dir, { fetchImpl, log: (l) => statusLogs.push(l) });
    assert.ok(status.running);
    assert.ok(!statusLogs.join('\n').includes(s.password));
    assert.match(statusLogs.join('\n'), /not shown/);
    // Second up: the container is reused, not recreated.
    const before = docker.calls.filter((c) => c[1] === 'run').length;
    assert.ok((await graphUp(dir, { exec: docker.exec, fetchImpl, log: silent, onPath: () => false, waitMs: 5000, poll: 50 })).ok);
    assert.equal(docker.calls.filter((c) => c[1] === 'run').length, before);
    graphDown(dir, { exec: docker.exec, log: silent });
    assert.ok(docker.calls.some((c) => c[1] === 'stop'));
  } finally {
    if (neo) await neo.close();
    cleanup(dir);
  }
});

test('graph up starts over when the saved password no longer matches the database (lost secrets file)', async () => {
  const dir = makeRepo(DEMO_FILES);
  const docker = fakeDocker({ exists: true, dbPassword: 'some-old-password' });
  const neo = await fakeNeo4j({ password: () => docker.state.dbPassword });
  try {
    const logs = [];
    const up = await graphUp(dir, { exec: docker.exec, ports: { http: neo.port, bolt: neo.port + 1 }, log: (l) => logs.push(l), onPath: () => false, waitMs: 5000, poll: 50 });
    assert.ok(up.ok, logs.join('\n'));
    assert.match(logs.join('\n'), /starting its database over/);
    assert.ok(docker.calls.some((c) => c[1] === 'volume' && c[2] === 'rm'));
    assert.equal(docker.state.dbPassword, readNeo4jSettings(dir).password);
  } finally {
    await neo.close();
    cleanup(dir);
  }
});

test('graph up with no Docker and no Neo4j says so in one line and changes nothing', async () => {
  const dir = makeRepo(DEMO_FILES);
  try {
    const logs = [];
    const r = await graphUp(dir, { exec: () => ({ status: 127, stdout: '', stderr: '' }), onPath: () => false, log: (l) => logs.push(l) });
    assert.equal(r.ok, false);
    assert.equal(logs.length, 1);
    assert.match(logs[0], /not installed.*keeps working on graph\.json/);
    assert.equal(readNeo4jSettings(dir), null);
  } finally {
    cleanup(dir);
  }
});

test('sync: batched UNWIND/MERGE, only changed files, removals, resume after a time cap, full rebuild', async () => {
  const files = { ...DEMO_FILES, 'src/payments/client.test.js': "import { chargeCard } from './client.js';\n" };
  for (let i = 0; i < 7; i++) files[`src/gen/m${i}.js`] = `import { placeOrder } from '../order.js';\nexport function g${i}() { return placeOrder; }\n`;
  const dir = makeRepo(files);
  const neo = await fakeNeo4j({ password: PW });
  try {
    const cfg = structuredClone(DEFAULT_CONFIG);
    const client = createClient({ url: neo.url, password: PW });
    let g = buildGraph(dir, cfg);
    writeJson(graphPath(dir), g);
    const fileBatches = () => neo.calls.filter((c) => /MERGE \(f:File \{path: r\.path\}\)/.test(c.statement));
    const sent = () => fileBatches().flatMap((c) => c.parameters.rows.map((r) => r.path));

    const first = await syncToNeo4j(dir, cfg, { client, graph: g, batchSize: 4 });
    assert.equal(first.upserted, Object.keys(g.files).length);
    assert.ok(fileBatches().length >= 3, 'batches of 4');
    assert.ok(fileBatches().every((c) => c.parameters.rows.length <= 4));
    assert.ok(neo.calls.some((c) => /MERGE \(a\)-\[:IMPORTS\]->\(b\)/.test(c.statement) && c.parameters.rows.some((r) => r.from === 'src/order.js' && r.to === 'src/payments/client.js')));
    assert.ok(neo.calls.some((c) => /MERGE \(t\)-\[:COVERS\]->\(f\)/.test(c.statement) && c.parameters.rows.some((r) => r.test === 'src/payments/client.test.js')));
    assert.ok(neo.calls.some((c) => /MERGE \(a\)-\[:CALLS\]->\(s\)/.test(c.statement) && c.parameters.rows.some((r) => r.id === 'src/order.js#placeOrder')));
    assert.ok(neo.calls.some((c) => /MERGE \(c:Commit/.test(c.statement)));

    neo.clear();
    const none = await syncToNeo4j(dir, cfg, { client, graph: g, batchSize: 4 });
    assert.equal(none.upserted, 0, 'nothing changed, nothing sent');
    assert.equal(fileBatches().length, 0);

    neo.clear();
    fs.writeFileSync(path.join(dir, 'src/payments/client.js'), 'export function chargeCard(a) { return a * 2; }\n');
    fs.rmSync(path.join(dir, 'src/gen/m6.js'));
    g = buildGraph(dir, cfg);
    writeJson(graphPath(dir), g);
    const inc = await syncToNeo4j(dir, cfg, { client, graph: g, batchSize: 4 });
    assert.ok(sent().includes('src/payments/client.js'));
    assert.ok(!sent().includes('src/gen/m3.js'), 'untouched files are not sent');
    assert.equal(inc.removed, 1);
    assert.ok(neo.calls.some((c) => c.parameters.paths && c.parameters.paths.includes('src/gen/m6.js')));

    // A time cap stops after the first batch; the next sync sends the rest, nothing twice.
    fs.rmSync(syncStatePath(dir));
    neo.clear();
    const capped = await syncToNeo4j(dir, cfg, { client, graph: g, batchSize: 2, budgetMs: 0 });
    assert.ok(capped.partial);
    const firstPart = sent();
    neo.clear();
    const rest = await syncToNeo4j(dir, cfg, { client, graph: g, batchSize: 2, budgetMs: 60000 });
    assert.ok(!rest.partial);
    assert.equal(new Set([...firstPart, ...sent()]).size, Object.keys(g.files).length);
    assert.equal(firstPart.filter((p) => sent().includes(p)).length, 0, 'resume skips what was sent');

    neo.clear();
    const full = await syncToNeo4j(dir, cfg, { client, graph: g, full: true });
    assert.ok(neo.calls[0].statement.includes('DETACH DELETE n'), 'rebuild wipes lightsout labels first');
    assert.equal(full.upserted, Object.keys(g.files).length);
    assert.deepEqual(planSync(g, { files: {} }).remove, []);
  } finally {
    await neo.close();
    cleanup(dir);
  }
});

test('context reads Neo4j when it is up: callers, tests, blast radius', async () => {
  const dir = makeRepo(DEMO_FILES);
  try {
    const cfg = loadConfig(dir);
    const rows = (s) => {
      if (/Symbol \{lname: w\}/.test(s)) return [{ file: 'src/order.js', hits: ['placeOrder'], n: 1 }];
      if (/toLower\(f\.path\) CONTAINS w/.test(s)) return [];
      if (/-\[:IMPORTS\]->/.test(s)) return [{ file: 'src/order.js', callers: ['src/api/checkout.js'] }];
      if (/-\[:COVERS\]->/.test(s)) return [{ test: 'test/order.test.js' }];
      return [];
    };
    const client = { run: async (s) => ({ rows: rows(s) }) };
    const ctx = await buildContextAsync(dir, 'change placeOrder', cfg, { client });
    assert.match(ctx, /src\/order\.js: placeOrder/);
    assert.match(ctx, /src\/order\.js is used by src\/api\/checkout\.js/);
    assert.match(ctx, /Tests that cover these files, run them: test\/order\.test\.js/);
  } finally {
    cleanup(dir);
  }
});

test('context falls back to graph.json fast when Neo4j hangs, errors or is down, and remembers it is down', async () => {
  const dir = makeRepo(DEMO_FILES);
  try {
    init({ cwd: dir, log: silent });
    const cfg = loadConfig(dir);
    const hang = { run: () => new Promise(() => {}) };
    const t0 = Date.now();
    const ctx = await buildContextAsync(dir, 'change placeOrder', cfg, { client: hang });
    assert.ok(Date.now() - t0 < cfg.graph.neo4j.contextBudgetMs + 3000);
    assert.match(ctx, /src\/order\.js: placeOrder/);
    assert.ok(recentlyDown(dir), 'a timeout marks Neo4j down for a while');
    const boom = { run: async () => Promise.reject(Object.assign(new Error('nope'), { kind: 'down' })) };
    assert.match(await buildContextAsync(dir, 'change placeOrder', cfg, { client: boom }), /placeOrder/);

    // Through the real hook, with a secrets file pointing at a port where nothing listens.
    fs.rmSync(path.join(dir, '.lightsout/state/neo4j-down.json'), { force: true });
    writeNeo4jSettings(dir, { url: 'http://127.0.0.1:9', user: 'neo4j', password: PW, database: 'neo4j' });
    assert.ok(neo4jFor(dir, cfg), 'settings make a client');
    const t1 = Date.now();
    const r = await runHookScript(path.join(dir, '.claude/lightsout/hooks/retrieve-context.mjs'), { prompt: 'change placeOrder' }, { cwd: dir });
    assert.equal(r.code, 0);
    assert.match(r.stdout, /\[lightsout 4D context\]/);
    assert.ok(!r.stdout.includes(PW));
    assert.ok(Date.now() - t1 < 15000);
    assert.ok(recentlyDown(dir));
    assert.equal(neo4jFor(dir, cfg), null, 'skipped while marked down');
    markDown(dir);
    const s = await runHookScript(path.join(dir, '.claude/lightsout/hooks/session-start.mjs'), { session_id: 'x' }, { cwd: dir, env: { LIGHTSOUT_GRAPH_WORKER: '0' } });
    assert.equal(s.code, 0);
    assert.match(s.stdout, /Neo4j: on/);
    assert.equal(await withBudget(20, () => new Promise(() => {}), 'fallback'), 'fallback');
  } finally {
    cleanup(dir);
  }
});
