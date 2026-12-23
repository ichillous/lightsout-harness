// The dashboard server: routes, read-only, 127.0.0.1 only, a live update over server-sent events when the
// graph syncs, Neo4j or graph.json as the source, and a page that has a mobile menu and no outside requests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { makeRepo, cleanup, silent, DEMO_FILES, ROOT } from './helpers.mjs';
import { startDashboard, pulse } from '../src/dashboard.mjs';
import { cleanPrefix, shapeMap, localProvider } from '../src/lib/graph-data.mjs';
import { syncAll } from '../harness/hooks/lib/graph-sync.mjs';
import { DEFAULT_CONFIG } from '../harness/hooks/lib/common.mjs';
import { init } from '../src/init.mjs';

function get(url, { method = 'GET', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers }, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

/** Read server-sent events until `want` is seen (or time runs out). */
function waitForEvent(url, want, ms = 8000) {
  return new Promise((resolve, reject) => {
    const seen = [];
    const req = http.get(url, (res) => {
      let buf = '';
      res.on('data', (d) => {
        buf += d;
        for (const m of buf.matchAll(/event: (\w+)/g)) if (!seen.includes(m[1])) seen.push(m[1]);
        if (seen.includes(want)) {
          req.destroy();
          resolve(seen);
        }
      });
    });
    req.on('error', () => {});
    setTimeout(() => {
      req.destroy();
      reject(new Error(`no "${want}" event; saw ${seen.join(', ')}`));
    }, ms);
  });
}

test('dashboard: routes, read-only, 127.0.0.1 only, security headers, and live updates on sync', async () => {
  const dir = makeRepo({ ...DEMO_FILES, 'src/payments/client.test.js': "import { chargeCard } from './client.js';\n" });
  init({ cwd: dir, log: silent });
  const d = await startDashboard({ root: dir, port: 0, pollMs: 50, log: silent, client: null });
  try {
    assert.equal(d.server.address().address, '127.0.0.1', 'bound to this computer only');
    assert.match(d.url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, '.lightsout/state/dashboard.json'), 'utf8')).url, d.url);

    const page = await get(d.url);
    assert.equal(page.status, 200);
    assert.match(page.headers['content-security-policy'], /default-src 'self'/);
    assert.equal(page.headers['x-content-type-options'], 'nosniff');
    for (const asset of ['app.js', 'app.css', 'favicon.svg']) assert.equal((await get(`${d.url}${asset}`)).status, 200, asset);

    const all = JSON.parse((await get(`${d.url}api/all`)).body);
    assert.equal(all.summary.backend, 'graph.json');
    assert.ok(all.summary.files >= 3);
    assert.equal(all.summary.tests, 2, 'test.js and client.test.js');
    assert.ok(Array.isArray(all.hotspots.byFanIn));
    assert.ok(all.coverage.modules.some((m) => m.module === 'src/payments' && m.covered === 1));
    assert.equal(all.run, null);

    const map = JSON.parse((await get(`${d.url}api/map?prefix=src/`)).body);
    assert.equal(map.prefix, 'src/');
    assert.ok(map.nodes.some((n) => n.id === 'src/payments/' && n.kind === 'dir'));
    assert.ok(map.edges.some((e) => e.from === 'src/order.js' && e.to === 'src/payments/'));
    for (const route of ['api/summary', 'api/hotspots', 'api/coverage', 'api/run', 'api/lessons', 'api/activity']) assert.equal((await get(`${d.url}${route}`)).status, 200, route);
    assert.equal((await get(`${d.url}api/map?prefix=../../etc/`)).status, 200, 'a bad prefix is cleaned, not followed');
    assert.equal((await get(`${d.url}nope`)).status, 404);

    assert.equal((await get(`${d.url}api/all`, { method: 'POST' })).status, 405, 'read-only');
    assert.equal((await get(`${d.url}api/all`, { method: 'DELETE' })).status, 405);
    assert.equal((await get(`${d.url}api/all`, { headers: { Host: 'evil.example:80' } })).status, 403, 'other host names are refused');

    // A sync (from the edit hook, a run round or `graph sync`) pushes an update to open pages.
    const events = waitForEvent(`${d.url}events`, 'update');
    await new Promise((r) => setTimeout(r, 200));
    fs.writeFileSync(path.join(dir, 'src/fresh.js'), 'export function fresh() {}\n');
    await syncAll(dir, DEFAULT_CONFIG, { reason: 'test' });
    const seen = await events;
    assert.deepEqual(seen.slice(0, 2), ['hello', 'update']);
    const after = JSON.parse((await get(`${d.url}api/summary`)).body);
    assert.ok(after.files > all.summary.files, 'the cache is cleared on update');
  } finally {
    await d.close();
    assert.ok(!fs.existsSync(path.join(dir, '.lightsout/state/dashboard.json')), 'state file removed on close');
    cleanup(dir);
  }
});

test('dashboard reads Neo4j when it is up and falls back to graph.json when a query fails', async () => {
  const dir = makeRepo(DEMO_FILES);
  init({ cwd: dir, log: silent });
  const neoClient = {
    run: async (s) => {
      if (/count\(f\) AS files/.test(s)) return { rows: [{ files: 123456, tests: 2000, symbols: 900000, modules: 340, imports: 1500000, head: 'abc', partial: false, builtAt: null }] };
      if (/MATCH \(c:Commit\)/.test(s)) return { rows: [] };
      throw Object.assign(new Error('boom'), { kind: 'query' });
    }
  };
  const d = await startDashboard({ root: dir, port: 0, log: silent, client: neoClient, writeState: false });
  try {
    const s = JSON.parse((await get(`${d.url}api/summary`)).body);
    assert.equal(s.backend, 'neo4j');
    assert.equal(s.files, 123456);
    const h = JSON.parse((await get(`${d.url}api/hotspots`)).body);
    assert.ok(Array.isArray(h.byChurn), 'fell back to graph.json');
  } finally {
    await d.close();
    cleanup(dir);
  }
});

test('map clustering stays small for huge repos: top groups plus one "more" node', () => {
  const groups = Array.from({ length: 1000 }, (_, i) => ({ key: `m${i}/`, files: 1000 - i, tests: 0, covered: 0, churn: 0, fanIn: 0 }));
  const m = shapeMap('', groups, [{ x: 'm0/', y: 'm1/', w: 5 }, { x: 'm0/', y: 'm999/', w: 1 }], 300);
  assert.equal(m.nodes.length, 301);
  assert.equal(m.nodes.at(-1).kind, 'more');
  assert.equal(m.truncated, 700);
  assert.deepEqual(m.edges, [{ from: 'm0/', to: 'm1/', weight: 5 }]);
  assert.equal(cleanPrefix('/a/b'), 'a/b/');
  assert.equal(cleanPrefix('a/../../b'), '');
  assert.equal(cleanPrefix(''), '');
});

test('the page: mobile hamburger menu, keyboard map, themes, no outside requests, safe rendering', () => {
  const html = fs.readFileSync(path.join(ROOT, 'harness/dashboard/index.html'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'harness/dashboard/app.css'), 'utf8');
  const js = fs.readFileSync(path.join(ROOT, 'harness/dashboard/app.js'), 'utf8');
  assert.match(html, /id="menu-btn"[^>]*aria-expanded="false"[^>]*aria-controls="nav"/);
  assert.match(css, /@media \(max-width: 860px\)[\s\S]*\.menu-btn \{\s*display: inline-grid;/);
  assert.match(html, /id="map-svg"[^>]*tabindex="0"/);
  assert.match(html, /class="skip" href="#main"/);
  assert.match(css, /\[data-theme="dark"\]/);
  assert.match(css, /prefers-reduced-motion/);
  assert.match(js, /new EventSource\('\/events'\)/);
  for (const text of [html, css, js]) assert.ok(!/https?:\/\/(?!www\.w3\.org\/2000\/svg)/.test(text), 'no CDN or outside URL');
  assert.ok(!/innerHTML|insertAdjacentHTML|document\.write/.test(js), 'data goes in as text, never as HTML');
});

test('pulse changes when a sync writes its status, so the page knows to refresh', async () => {
  const dir = makeRepo(DEMO_FILES);
  try {
    const before = pulse(dir);
    await syncAll(dir, DEFAULT_CONFIG, { reason: 'test' });
    assert.notEqual(pulse(dir), before);
    const p = localProvider(dir, DEFAULT_CONFIG);
    assert.equal((await p.summary()).backend, 'graph.json');
  } finally {
    cleanup(dir);
  }
});
