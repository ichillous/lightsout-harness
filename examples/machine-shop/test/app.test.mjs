// The reference ERP's acceptance tests. Each blueprint test (T-<module>-<n>) is named in a title.
// No network: the app runs in this process, and HTTP tests use 127.0.0.1 on a free port.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { validateConfig, loadConfig, ConfigError } from '../app/config.mjs';
import { createErp, ErpError } from '../app/erp.mjs';
import { openStore } from '../app/store.mjs';
import { buildSeed } from '../app/seed.mjs';
import { startServer, ROUTES } from '../app/server.mjs';
import { gs1Zpl, CODE128, code128Widths } from '../app/labels.mjs';

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = JSON.parse(fs.readFileSync(path.join(HERE, 'erp.config.json'), 'utf8'));
const OPS = { actor: 'mcp:ops', role: 'ops-agent', reason: 'ops agent test' };

const merge = (a, b) => {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return b;
  const out = { ...(a && typeof a === 'object' && !Array.isArray(a) ? a : {}) };
  for (const [k, v] of Object.entries(b)) out[k] = merge(out[k], v);
  return out;
};
/** A clock that moves one second per reading, so lots made later are younger. */
const clock = (start = '2026-06-15T13:00:00Z') => {
  let t = Date.parse(start);
  return () => new Date((t += 1000));
};
function cfg(patch = {}) {
  const { config, problems } = validateConfig(merge(structuredClone(BASE), patch));
  assert.deepEqual(problems, []);
  return config;
}
function plant(patch, { file = null } = {}) {
  const config = cfg(patch);
  const now = clock();
  const store = openStore({ file, seed: () => buildSeed(config, { now }) });
  const erp = createErp({ config, store, now });
  return {
    erp,
    store,
    config,
    w: (op, input, ctx = {}) => erp.write(op, input, { actor: 'tester', role: 'owner', reason: 'test reason', ...ctx }),
    r: (op, input = {}, ctx = {}) => erp.read(op, input, { role: 'owner', ...ctx }),
    audit: () => store.read().audit.length,
    stock: (sku, location) => erp.read('getStock', { sku, location }, { role: 'owner' })
  };
}
const fails = (fn, status, re) => assert.throws(fn, (e) => e instanceof ErpError && e.status === status && (!re || re.test(e.message)) ? true : assert.fail(`got ${e.status}: ${e.message}`));

async function serve(patch, opts = {}) {
  const config = cfg(patch);
  const app = await startServer({ config, port: 0, now: clock(), ...opts });
  const call = async (method, route, body, headers = {}) => {
    const res = await fetch(`${app.url}/api${route}`, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const type = res.headers.get('content-type') || '';
    const data = type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer());
    return { status: res.status, data, headers: res.headers };
  };
  return { ...app, call };
}
const asOps = { 'X-Audit-Actor': 'mcp:ops', 'X-Audit-Reason': 'ops agent test' };

// ---------------------------------------------------------------- config

test('T-config-1 the app refuses to start on an invalid config and names the bad key', () => {
  const bad = validateConfig(merge(structuredClone(BASE), { labels: { format: 'png' }, inventory: { allowNegative: 'yes' }, colour: 'blue' }));
  assert.equal(bad.config, null);
  assert.ok(bad.problems.some((p) => p.startsWith('labels.format')));
  assert.ok(bad.problems.some((p) => p.startsWith('inventory.allowNegative')));
  assert.ok(bad.problems.some((p) => p.startsWith('colour')));
  const leak = validateConfig(merge(structuredClone(BASE), { roles: { 'ops-agent': ['*'] } }));
  assert.ok(leak.problems.some((p) => /roles\.ops-agent may not include invoices\.create/.test(p)));
  const needs = validateConfig(merge(structuredClone(BASE), { modules: { sales: false } }));
  assert.ok(needs.problems.some((p) => p.startsWith('modules.shipping needs modules.sales')));

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-config-'));
  try {
    const file = path.join(dir, 'erp.config.json');
    fs.writeFileSync(file, '{ not json');
    assert.throws(() => loadConfig(file), ConfigError);
    fs.writeFileSync(file, JSON.stringify(merge(structuredClone(BASE), { invoices: { terms: 'SOMETIME' } })));
    const r = spawnSync(process.execPath, [path.join(HERE, 'app', 'server.mjs')], { env: { ...process.env, ERP_CONFIG: file, ERP_DATA: path.join(dir, 'erp.json'), PORT: '0' }, encoding: 'utf8', timeout: 20000, windowsHide: true });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /invoices\.terms/);
    assert.equal(fs.existsSync(path.join(dir, 'erp.json')), false, 'no data is written on a bad config');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('T-config-2 a module that is off has no routes, menu entries or MCP writes', async () => {
  const off = { modules: { shipping: false, invoices: false, labels: false } };
  const app = await serve(off);
  try {
    for (const [method, route, body] of [['POST', '/sales-orders/SO-5001/shipments', {}], ['GET', '/shipments'], ['POST', '/labels/print', { kind: 'item', ref: 'SHAFT-300' }], ['GET', '/invoices']]) {
      const r = await app.call(method, route, body, asOps);
      assert.equal(r.status, 404, `${method} ${route}`);
      assert.match(r.data.error, /module is off/);
    }
    const dash = await app.call('GET', '/dashboard');
    assert.deepEqual(dash.data.modules, ['purchasing', 'receiving', 'production', 'sales']);
    assert.equal(app.erp.read('searchAudit', { actor: 'mcp:ops' }, { role: 'owner' }).count, 0);
  } finally {
    await app.close();
  }
});

test('T-config-3 unit conversions round-trip (box -> ea -> box) with no drift', () => {
  const p = plant();
  for (const qty of [1, 3, 7, 0.1, 0.3, 2.5, 99.99]) {
    const ea = p.r('convertUnits', { qty, from: 'box', to: 'ea', sku: 'SCREW-10-32' }).result;
    assert.equal(p.r('convertUnits', { qty: ea, from: 'ea', to: 'box', sku: 'SCREW-10-32' }).result, qty);
    const inches = p.r('convertUnits', { qty, from: 'bar', to: 'in' }).result;
    const feet = p.r('convertUnits', { qty: inches, from: 'in', to: 'ft' }).result;
    assert.equal(p.r('convertUnits', { qty: feet, from: 'ft', to: 'bar' }).result, qty);
  }
  fails(() => p.r('convertUnits', { qty: 1, from: 'box', to: 'ea', sku: 'SHAFT-300' }), 400, /No conversion/);
});

// ---------------------------------------------------------------- core and audit

test('T-core-1 every write endpoint rejects a call with no reason when the caller is the ops agent', async () => {
  const app = await serve();
  try {
    const before = app.store.read().audit.length;
    const writes = ROUTES.filter((r) => r.method !== 'GET');
    assert.ok(writes.length >= 25);
    for (const r of writes) {
      const route = r.pattern.replace(/:(\w+)/g, 'X');
      const res = await app.call(r.method, route, {}, { 'X-Audit-Actor': 'mcp:ops' });
      const mayDo = app.erp.ops[r.op];
      const allowed = BASE.roles['ops-agent'].some((p) => p === mayDo.perm || (p.endsWith('.*') && mayDo.perm.startsWith(p.slice(0, -1))));
      assert.equal(res.status, allowed ? 400 : 403, `${r.method} ${r.pattern}: ${res.data.error}`);
      if (allowed) assert.match(res.data.error, /must give a reason/);
    }
    assert.equal(app.store.read().audit.length, before);
  } finally {
    await app.close();
  }
});

test('T-core-2 T-audit-4 a failed write leaves no partial rows and no audit entry', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-store-'));
  try {
    const file = path.join(dir, 'erp.json');
    const p = plant({}, { file });
    const bytes = fs.readFileSync(file);
    const audit = p.audit();
    // The first line is fine, the second is over the ordered quantity: neither may land.
    fails(() => p.w('receivePo', { po: 'PO-1001', lines: [{ sku: 'AL6061-BAR-1.0', qty: 2, lot: 'H-1' }, { sku: 'STL4140-BAR-1.5', qty: 7, lot: 'H-2' }] }, OPS), 409, /most allowed 6/);
    fails(() => p.w('shipOrder', { so: 'SO-5002', lines: [{ sku: 'SHAFT-300', qty: 13 }] }, OPS), 409);
    assert.equal(p.audit(), audit);
    assert.equal(p.stock('AL6061-BAR-1.0').onHold, 0);
    assert.equal(p.r('getPurchaseOrder', { po: 'PO-1001' }).lines[0].received, 0);
    assert.ok(fs.readFileSync(file).equals(bytes), 'the data file is untouched');
    assert.equal(fs.readdirSync(dir).length, 1, 'no temp files left behind');
    // A reopened store sees exactly the same state.
    assert.equal(openStore({ file }).read().audit.length, audit);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('T-core-3 the MCP smoke check passes, and ops/mcp is the template unchanged', () => {
  const tpl = path.join(HERE, '..', '..', 'harness', 'templates', 'mcp-ops');
  const server = path.join(HERE, 'ops', 'mcp', 'server.mjs');
  const tools = 'list_items,get_stock,receive_po,create_work_order,move_work_order,create_sales_order,ship_order,print_labels,whats_late,search_audit,connection_status';
  const r = spawnSync(process.execPath, [path.join(HERE, 'ops', 'mcp', 'smoke.mjs'), server, '--expect', tools], { encoding: 'utf8', timeout: 30000, windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /mcp-smoke: ok \(11 tools/);
  if (fs.existsSync(tpl)) for (const f of fs.readdirSync(tpl)) assert.equal(fs.readFileSync(path.join(HERE, 'ops', 'mcp', f), 'utf8'), fs.readFileSync(path.join(tpl, f), 'utf8'), f);
});

test('T-audit-1 each write adds exactly one entry with actor, reason and before/after', () => {
  const p = plant();
  let n = p.audit();
  const writes = [
    ['receivePo', { po: 'PO-1002', lines: [{ sku: 'SCREW-10-32', qty: 1 }] }, 'purchase_order', 'PO-1002'],
    ['createWorkOrder', { sku: 'SHAFT-300', qty: 2 }, 'work_order', 'WO-3002'],
    ['shipOrder', { so: 'SO-5002' }, 'sales_order', 'SO-5002'],
    ['printLabels', { kind: 'item', ref: 'SHAFT-300' }, 'label_job', 'SHAFT-300']
  ];
  for (const [op, input, entity, id] of writes) {
    p.w(op, input, OPS);
    n++;
    const all = p.store.read().audit;
    assert.equal(all.length, n, op);
    const e = all[all.length - 1];
    assert.equal(e.actor, 'mcp:ops');
    assert.equal(e.role, 'ops-agent');
    assert.equal(e.reason, 'ops agent test');
    assert.equal(e.entity, entity);
    assert.equal(e.entityId, id);
    assert.ok('before' in e && e.after, op);
    assert.ok(e.tool, op);
  }
  const ship = p.store.read().audit.find((e) => e.entityId === 'SO-5002' && e.action === 'ship');
  assert.equal(ship.before.status, 'open');
  assert.equal(ship.after.status, 'shipped');
});

test('T-audit-2 reads add no entries', async () => {
  const app = await serve();
  try {
    const before = app.store.read().audit.length;
    for (const r of ROUTES.filter((x) => x.method === 'GET')) {
      const route = r.pattern.replace(':sku', 'SHAFT-300').replace(':po', 'PO-1001').replace(':wo', 'WO-3001').replace(':so', 'SO-5001').replace(':lot', 'H-88120').replace(/:(\w+)/g, 'X');
      await app.call('GET', route.includes('/stock') && !route.includes('moves') ? `${route}?sku=SHAFT-300` : route.includes('convert') ? `${route}?qty=1&from=bar&to=in` : route);
    }
    assert.equal(app.store.read().audit.length, before);
  } finally {
    await app.close();
  }
});

test('T-audit-3 there is no way to edit or delete an entry', async () => {
  const app = await serve();
  try {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) for (const route of ['/audit', '/audit/A-1']) assert.equal((await app.call(method, route, method === 'DELETE' ? undefined : {})).status, 405, `${method} ${route}`);
    assert.ok(!Object.values(app.erp.ops).some((o) => o.kind === 'write' && /audit/i.test(o.perm)), 'no write operation touches the audit log');
    assert.equal(app.store.read().audit[0].id, 'A-1');
  } finally {
    await app.close();
  }
});

test('T-audit-5 a token placed in a request never appears in an entry', async () => {
  const token = 'fake-test-token-0123456789';
  const app = await serve({}, { token });
  try {
    const auth = { Authorization: `Bearer ${token}` };
    assert.equal((await app.call('GET', '/items')).status, 401);
    assert.equal((await app.call('GET', '/items', undefined, { Authorization: 'Bearer wrong' })).status, 401);
    const r = await app.call('POST', '/items', { sku: 'TEST-1', name: `Leaked ${token}`, apiToken: token, reason: `use token ${token} and Bearer ${token}` }, auth);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    await app.call('POST', '/sales-orders/SO-5002/shipments', { reason: 'ship' }, auth);
    const sh = app.store.read().shipments.at(-1).shipment;
    const inv = await app.call('POST', '/invoices', { shipment: sh }, auth);
    await app.call('POST', `/invoices/${inv.data.id}/post`, {}, auth);
    const pay = await app.call('POST', `/invoices/${inv.data.id}/payments`, { amount: 10, method: 'card', cardNumber: '4111111111111111', reason: 'card 4111111111111111' }, auth);
    assert.equal(pay.status, 200, JSON.stringify(pay.data));
    const all = JSON.stringify(app.store.read().audit);
    assert.ok(!all.includes(token), 'token leaked into the audit log');
    assert.ok(!all.includes('4111111111111111'), 'card number leaked into the audit log');
    assert.ok(all.includes('[redacted]') || all.includes('[masked]'));
    assert.equal(app.store.read().invoices.at(-1).payments[0].last4, '1111');
  } finally {
    await app.close();
  }
});

// ---------------------------------------------------------------- items, units, BOMs

test('T-items-1 duplicate SKU (any case) is rejected', () => {
  const p = plant();
  fails(() => p.w('createItem', { sku: 'shaft-300', name: 'Again', type: 'finished', uom: 'ea' }), 409, /already exists/);
  fails(() => p.w('updateItem', { sku: 'SHAFT-300', newSku: 'SHAFT-301' }), 409, /never changes/);
});

test('T-items-2 changing tracking with stock on hand is rejected', () => {
  const p = plant();
  fails(() => p.w('updateItem', { sku: 'SHAFT-300', tracking: 'lot' }), 409, /has stock/);
  p.w('createItem', { sku: 'SPACER-1', name: 'Spacer', type: 'part', uom: 'ea' });
  assert.equal(p.w('updateItem', { sku: 'SPACER-1', tracking: 'lot' }).tracking, 'lot');
});

test('T-items-3 a BOM cycle of any depth is rejected', () => {
  const p = plant();
  for (const s of ['A-1', 'B-1', 'C-1']) p.w('createItem', { sku: s, name: s, type: 'part', uom: 'ea' });
  p.w('saveBom', { sku: 'A-1', lines: [{ sku: 'B-1', qty: 1 }] });
  p.w('saveBom', { sku: 'B-1', lines: [{ sku: 'C-1', qty: 1 }] });
  fails(() => p.w('saveBom', { sku: 'C-1', lines: [{ sku: 'A-1', qty: 1 }] }), 400, /BOM cycle: C-1 uses A-1 uses B-1 uses C-1/);
  fails(() => p.w('saveBom', { sku: 'A-1', rev: 'B', lines: [{ sku: 'A-1', qty: 1 }] }), 400, /uses itself/);
});

test('T-items-4 activating a BOM revision makes the old one obsolete', () => {
  const p = plant();
  p.w('saveBom', { sku: 'AERO-PIN-200', lines: [{ sku: 'STL4140-BAR-1.5', qty: 3.25 }] });
  const r = p.w('activateBom', { sku: 'AERO-PIN-200', rev: 'B' });
  assert.deepEqual(r, { sku: 'AERO-PIN-200', active: 'B', obsolete: 'A' });
  const boms = p.r('listBoms', { sku: 'AERO-PIN-200' }).boms;
  assert.deepEqual(boms.map((b) => `${b.rev}:${b.status}`), ['A:obsolete', 'B:active']);
  fails(() => p.w('saveBom', { sku: 'AERO-PIN-200', rev: 'A', lines: [{ sku: 'STL4140-BAR-1.5', qty: 1 }] }), 409, /obsolete/);
});

test('T-items-5 3 boxes of 100 convert to 300 ea and back', async () => {
  const app = await serve();
  try {
    assert.equal((await app.call('GET', '/units/convert?qty=3&from=box&to=ea&sku=SCREW-10-32')).data.result, 300);
    assert.equal((await app.call('GET', '/units/convert?qty=300&from=ea&to=box&sku=SCREW-10-32')).data.result, 3);
  } finally {
    await app.close();
  }
});

// ---------------------------------------------------------------- inventory

test('T-inv-1 a move that would make on-hand negative is rejected (allowNegative off)', () => {
  const p = plant();
  fails(() => p.w('transferStock', { sku: 'SHAFT-300', qty: 16, from: 'FG-01', to: 'SHIP' }), 409, /have 15, need 16/);
  fails(() => p.w('adjustStock', { sku: 'SCREW-10-32', location: 'BIN-A', qty: -401 }), 409);
  fails(() => p.w('adjustStock', { sku: 'SCREW-10-32', location: 'BIN-A', qty: -1 }, { reason: '' }), 400, /needs a reason/);
  assert.equal(p.stock('SHAFT-300').onHand, 15);
});

test('T-inv-2 summing all moves equals current stock for every row', () => {
  const p = plant();
  p.w('receivePo', { po: 'PO-1001', lines: [{ sku: 'STL4140-BAR-1.5', qty: 2, lot: 'H-9' }] }, OPS);
  p.w('transferStock', { sku: 'STL4140-BAR-1.5', qty: 288, from: 'QA-HOLD', to: 'BAR-RACK', lot: 'H-9' }, { reason: 'Mill cert checked' });
  const wo = p.w('createWorkOrder', { sku: 'SHAFT-300', qty: 40, release: true }, OPS);
  for (const step of [10, 20]) p.w('moveWorkOrder', { wo: wo.wo, to: 'in_progress', step }, OPS);
  p.w('moveWorkOrder', { wo: wo.wo, to: 'done', qtyGood: 38, qtyScrap: 2 }, OPS);
  p.w('shipOrder', { so: 'SO-5002' }, OPS);
  p.w('adjustStock', { sku: 'SCREW-10-32', location: 'BIN-A', countTo: 397 }, { reason: 'Cycle count' });
  assert.deepEqual(p.erp.verify(), []);
  // 432 + 288 - 400 (40 shafts x 10 in) = 320 in of steel left.
  assert.equal(p.stock('STL4140-BAR-1.5').available, 320);
  assert.equal(p.stock('SHAFT-300').onHand, 15 + 38 - 12);
});

test('T-inv-3 the same serial cannot be received twice or be in two places', () => {
  const p = plant({ inventory: { tracking: { serial: ['GAUGE-*'] } } });
  p.w('createItem', { sku: 'GAUGE-1', name: 'Thread gauge', type: 'part', uom: 'ea' });
  const po = p.w('createPurchaseOrder', { supplier: 'FASTENERS', send: true, lines: [{ sku: 'GAUGE-1', qty: 3 }] });
  fails(() => p.w('receivePo', { po: po.po, lines: [{ sku: 'GAUGE-1', qty: 2, serials: ['S1', 'S1'] }] }), 400, /exactly 2 different serials/);
  p.w('receivePo', { po: po.po, lines: [{ sku: 'GAUGE-1', qty: 1, serials: ['S1'] }] });
  fails(() => p.w('receivePo', { po: po.po, lines: [{ sku: 'GAUGE-1', qty: 1, serials: ['S1'] }] }), 409, /serial S1 is already in stock/);
  p.w('transferStock', { sku: 'GAUGE-1', qty: 1, from: 'RECV', to: 'BIN-A', serial: 'S1' });
  assert.deepEqual(p.stock('GAUGE-1').rows.map((r) => `${r.location}:${r.serial}:${r.qty}`), ['BIN-A:S1:1']);
});

test('T-inv-4 stock in QA-HOLD cannot be picked', () => {
  const p = plant();
  p.w('receivePo', { po: 'PO-1001', lines: [{ sku: 'AL6061-BAR-1.0', qty: 10, lot: 'H-NEW' }] }, OPS);
  const so = p.w('createSalesOrder', { customer: 'INDCO', lines: [{ sku: 'AL6061-BAR-1.0', qty: 700 }] });
  const pick = p.r('pickList', { so: so.so });
  assert.ok(pick.lines.every((l) => l.location !== 'QA-HOLD'));
  assert.match(pick.lines.find((l) => l.short).short, /have 648, need 700 \(1440 more is on hold\)/);
  fails(() => p.w('shipOrder', { so: so.so, lines: [{ sku: 'AL6061-BAR-1.0', qty: 5, location: 'QA-HOLD' }] }), 409, /on hold/);
  fails(() => p.w('shipOrder', { so: so.so, lines: [{ sku: 'AL6061-BAR-1.0', qty: 5, lot: 'H-NEW' }] }), 409, /Not enough/);
});

test('T-inv-5 a transfer moves qty, lot and serial together and keeps the total', () => {
  const p = plant();
  p.w('transferStock', { sku: 'STL4140-BAR-1.5', qty: 100, from: 'BAR-RACK', to: 'WIP', lot: 'H-88120' });
  const s = p.stock('STL4140-BAR-1.5');
  assert.equal(s.onHand, 432);
  assert.deepEqual(s.rows.map((r) => `${r.location}:${r.lot}:${r.qty}`).sort(), ['BAR-RACK:H-88120:332', 'WIP:H-88120:100']);
  fails(() => p.w('transferStock', { sku: 'STL4140-BAR-1.5', qty: 1, from: 'BAR-RACK', to: 'WIP' }), 400, /lot-tracked/);
});

test('T-inv-6 two concurrent issues of the last unit: one wins, one is rejected', async () => {
  const app = await serve();
  try {
    const a = await app.call('POST', '/sales-orders', { customer: 'INDCO', lines: [{ sku: 'SHAFT-300', qty: 15 }] }, asOps);
    const b = await app.call('POST', '/sales-orders', { customer: 'INDCO', lines: [{ sku: 'SHAFT-300', qty: 15 }] }, asOps);
    const [x, y] = await Promise.all([app.call('POST', `/sales-orders/${a.data.so}/shipments`, {}, asOps), app.call('POST', `/sales-orders/${b.data.so}/shipments`, {}, asOps)]);
    assert.deepEqual([x.status, y.status].sort(), [200, 409]);
    assert.equal(app.erp.read('getStock', { sku: 'SHAFT-300' }, { role: 'owner' }).onHand, 0);
    assert.deepEqual(app.erp.verify(), []);
  } finally {
    await app.close();
  }
});

// ---------------------------------------------------------------- purchasing and receiving

test('T-po-1 receive 40 of 50: status partial, stock +40, one audit entry with the reason', () => {
  const p = plant();
  const po = p.w('createPurchaseOrder', { supplier: 'FASTENERS', send: true, lines: [{ sku: 'SCREW-10-32', qty: 50 }] });
  const n = p.audit();
  const r = p.w('receivePo', { po: po.po, lines: [{ sku: 'SCREW-10-32', qty: 40 }] }, { ...OPS, reason: 'Box count at the dock' });
  assert.equal(r.status, 'partial');
  assert.equal(p.stock('SCREW-10-32', 'RECV').onHand, 40);
  assert.equal(p.audit(), n + 1);
  assert.equal(p.store.read().audit.at(-1).reason, 'Box count at the dock');
  // Receiving in boxes converts to each: 5 boxes of 100 = 500 ea.
  p.w('receivePo', { po: 'PO-1002', lines: [{ sku: 'SCREW-10-32', qty: 5 }] }, OPS);
  assert.equal(p.stock('SCREW-10-32', 'RECV').onHand, 540);
});

test('T-po-2 receiving past ordered + tolerance is rejected and nothing changes', () => {
  const p = plant();
  fails(() => p.w('receivePo', { po: 'PO-1002', lines: [{ sku: 'SCREW-10-32', qty: 6 }] }, OPS), 409, /most allowed 5/);
  assert.equal(p.stock('SCREW-10-32', 'RECV').onHand, 0);
  const loose = plant({ receiving: { overReceiptTolerancePct: 20 } });
  assert.equal(loose.w('receivePo', { po: 'PO-1002', lines: [{ sku: 'SCREW-10-32', qty: 6 }] }, OPS).status, 'received');
  fails(() => loose.w('receivePo', { po: 'PO-1002', lines: [{ sku: 'SCREW-10-32', qty: 1 }] }, OPS), 409, /only sent or partly received/);
});

test('T-po-3 a lot-tracked line without a lot is rejected', () => {
  const p = plant();
  fails(() => p.w('receivePo', { po: 'PO-1001', lines: [{ sku: 'AL6061-BAR-1.0', qty: 1 }] }, OPS), 400, /lot-tracked: give the lot/);
});

test('T-po-4 receiving a cancelled or received PO is rejected', () => {
  const p = plant();
  const po = p.w('createPurchaseOrder', { supplier: 'METALS', lines: [{ sku: 'AL6061-BAR-1.0', qty: 1, uom: 'bar' }] });
  fails(() => p.w('receivePo', { po: po.po, lines: [{ sku: 'AL6061-BAR-1.0', qty: 1, lot: 'X' }] }), 409, /is draft/);
  fails(() => p.w('cancelPurchaseOrder', { po: po.po }, { reason: '' }), 400, /needs a reason/);
  p.w('cancelPurchaseOrder', { po: po.po }, { reason: 'Ordered by mistake' });
  fails(() => p.w('receivePo', { po: po.po, lines: [{ sku: 'AL6061-BAR-1.0', qty: 1, lot: 'X' }] }), 409, /is cancelled/);
  p.w('receivePo', { po: 'PO-1002', lines: [{ sku: 'SCREW-10-32', qty: 5 }] });
  fails(() => p.w('receivePo', { po: 'PO-1002', lines: [{ sku: 'SCREW-10-32', qty: 1 }] }), 409, /is received/);
});

test('T-po-5 an inspect item lands in QA-HOLD', () => {
  const p = plant();
  const r = p.w('receivePo', { po: 'PO-1001', lines: [{ sku: 'STL4140-BAR-1.5', qty: 1, lot: 'H-7', location: 'BAR-RACK' }] }, OPS);
  assert.equal(r.lines[0].location, 'QA-HOLD');
  assert.equal(r.lines[0].stockQty, 144);
  assert.match(r.note, /QA-HOLD/);
  assert.equal(p.stock('STL4140-BAR-1.5').onHold, 144);
  // Releasing it after the cert check is a transfer with a reason.
  fails(() => p.w('transferStock', { sku: 'STL4140-BAR-1.5', qty: 144, from: 'QA-HOLD', to: 'BAR-RACK', lot: 'H-7' }, { reason: '' }), 400);
  p.w('transferStock', { sku: 'STL4140-BAR-1.5', qty: 144, from: 'QA-HOLD', to: 'BAR-RACK', lot: 'H-7' }, { role: 'quality', reason: 'Mill cert checked' });
  assert.equal(p.stock('STL4140-BAR-1.5').onHold, 0);
});

test('T-po-6 the same receipt sent twice with one Idempotency-Key adds stock once', async () => {
  const app = await serve();
  try {
    const body = { lines: [{ sku: 'SCREW-10-32', qty: 2 }] };
    const headers = { ...asOps, 'Idempotency-Key': 'rcv-key-1' };
    const one = await app.call('POST', '/purchase-orders/PO-1002/receipts', body, headers);
    const two = await app.call('POST', '/purchase-orders/PO-1002/receipts', body, headers);
    assert.equal(one.status, 200);
    assert.equal(two.status, 200);
    assert.equal(two.headers.get('idempotent-replayed'), 'true');
    assert.deepEqual(two.data, one.data);
    assert.equal(app.erp.read('getStock', { sku: 'SCREW-10-32', location: 'RECV' }, { role: 'owner' }).onHand, 200);
    const other = await app.call('POST', '/work-orders', { sku: 'SHAFT-300', qty: 1 }, headers);
    assert.equal(other.status, 422);
  } finally {
    await app.close();
  }
});

test('T-po-7 a PO past expected_date and not received shows on whats_late', () => {
  const p = plant();
  const row = p.r('late').rows.find((r) => r.id === 'PO-1001');
  assert.equal(row.late, true);
  assert.equal(row.daysLate, 2);
  assert.equal(p.r('late').rows.some((r) => r.id === 'PO-1002'), false);
  assert.equal(p.r('late', { horizonDays: 10 }).rows.some((r) => r.id === 'PO-1002'), true);
  p.w('receivePo', { po: 'PO-1001', lines: [{ sku: 'AL6061-BAR-1.0', qty: 10, lot: 'A' }, { sku: 'STL4140-BAR-1.5', qty: 6, lot: 'B' }] });
  assert.equal(p.r('late').rows.some((r) => r.id === 'PO-1001'), false);
});

// ---------------------------------------------------------------- production

test('T-wo-1 planned -> released -> in_progress -> done adds finished stock and issues components', () => {
  const p = plant();
  const wo = p.w('createWorkOrder', { sku: 'AERO-BRKT-100', qty: 5 }, OPS);
  assert.equal(wo.status, 'planned');
  assert.equal(p.w('moveWorkOrder', { wo: wo.wo, to: 'released' }, OPS).bomRev, 'A');
  for (const step of [10, 20, 30, 40]) p.w('moveWorkOrder', { wo: wo.wo, to: 'in_progress', step }, OPS);
  const done = p.w('moveWorkOrder', { wo: wo.wo, to: 'done', qtyGood: 5 }, OPS);
  assert.equal(done.status, 'done');
  assert.equal(done.lot, wo.wo);
  assert.equal(p.stock('AERO-BRKT-100', 'FG-01').onHand, 15);
  assert.equal(p.stock('SCREW-10-32').onHand, 390);
  // 20 in of aluminum, oldest heat lot first.
  assert.deepEqual(done.consumed.map((c) => `${c.sku}:${c.lot}:${c.qty}`), ['AL6061-BAR-1.0:H-24117:20', 'SCREW-10-32:null:10']);
});

test('T-wo-2 done and cancelled work orders cannot move; steps are not skipped', () => {
  const p = plant();
  const wo = p.w('createWorkOrder', { sku: 'AERO-PIN-200', qty: 1, release: true }, OPS);
  p.w('moveWorkOrder', { wo: wo.wo, to: 'in_progress' }, OPS);
  fails(() => p.w('moveWorkOrder', { wo: wo.wo, to: 'in_progress', step: 30 }, OPS), 409, /can't skip step 20 LATHE/);
  fails(() => p.w('moveWorkOrder', { wo: wo.wo, to: 'done' }, OPS), 409, /can't skip step 20 LATHE, 30 INSPECT/);
  p.w('moveWorkOrder', { wo: wo.wo, to: 'in_progress' }, OPS);
  p.w('moveWorkOrder', { wo: wo.wo, to: 'in_progress' }, OPS);
  p.w('moveWorkOrder', { wo: wo.wo, to: 'done' }, OPS);
  for (const to of ['released', 'in_progress', 'cancelled', 'planned']) fails(() => p.w('moveWorkOrder', { wo: wo.wo, to }, OPS), 409, /closed/);
  const c = p.w('createWorkOrder', { sku: 'SHAFT-300', qty: 1 }, OPS);
  p.w('moveWorkOrder', { wo: c.wo, to: 'cancelled' }, OPS);
  fails(() => p.w('moveWorkOrder', { wo: c.wo, to: 'released' }, OPS), 409, /closed/);
  // SHAFT-300's deburr step is optional, so it may be skipped.
  const s = p.w('createWorkOrder', { sku: 'SHAFT-300', qty: 1, release: true }, OPS);
  p.w('moveWorkOrder', { wo: s.wo, to: 'in_progress' }, OPS);
  p.w('moveWorkOrder', { wo: s.wo, to: 'in_progress' }, OPS);
  assert.equal(p.w('moveWorkOrder', { wo: s.wo, to: 'done' }, OPS).status, 'done');
});

test('T-wo-3 backflush short of a component rejects the move and changes nothing', () => {
  const p = plant();
  const wo = p.w('createWorkOrder', { sku: 'SHAFT-300', qty: 100, release: true }, OPS);
  p.w('moveWorkOrder', { wo: wo.wo, to: 'in_progress' }, OPS);
  p.w('moveWorkOrder', { wo: wo.wo, to: 'in_progress' }, OPS);
  const n = p.audit();
  fails(() => p.w('moveWorkOrder', { wo: wo.wo, to: 'done' }, OPS), 409, /Not enough STL4140-BAR-1.5 to use: have 432, need 1000/);
  assert.equal(p.r('getWorkOrder', { wo: wo.wo }).status, 'in_progress');
  assert.equal(p.stock('STL4140-BAR-1.5').onHand, 432);
  assert.equal(p.stock('SHAFT-300').onHand, 15);
  assert.equal(p.audit(), n);
  fails(() => p.w('moveWorkOrder', { wo: wo.wo, to: 'done', qtyGood: 1, qtyScrap: 1 }, { ...OPS, reason: '' }), 400);
});

test('T-wo-4 editing the BOM after release does not change that WO', () => {
  const p = plant();
  const wo = p.w('createWorkOrder', { sku: 'AERO-PIN-200', qty: 10, release: true }, OPS);
  p.w('saveBom', { sku: 'AERO-PIN-200', lines: [{ sku: 'STL4140-BAR-1.5', qty: 5 }] });
  p.w('activateBom', { sku: 'AERO-PIN-200', rev: 'B' });
  for (let i = 0; i < 3; i++) p.w('moveWorkOrder', { wo: wo.wo, to: 'in_progress' }, OPS);
  const done = p.w('moveWorkOrder', { wo: wo.wo, to: 'done' }, OPS);
  assert.equal(done.bomRev, 'A');
  assert.equal(done.consumed.reduce((a, c) => a + c.qty, 0), 30);
  // A new work order gets rev B.
  assert.equal(p.w('createWorkOrder', { sku: 'AERO-PIN-200', qty: 1, release: true }, OPS).bomRev, 'B');
});

test('T-wo-5 a work order past due and not done shows on whats_late', () => {
  const p = plant();
  const row = p.r('late').rows.find((r) => r.id === 'WO-3001');
  assert.equal(row.late, true);
  assert.equal(row.status, 'released');
  p.w('moveWorkOrder', { wo: 'WO-3001', to: 'cancelled' }, { reason: 'Customer moved the job' });
  assert.equal(p.r('late').rows.some((r) => r.id === 'WO-3001'), false);
});

// ---------------------------------------------------------------- sales and shipping

test('T-so-1 shipping all open lines: stock down, status shipped, one shipment, one audit entry', () => {
  const p = plant();
  const n = p.audit();
  const sh = p.w('shipOrder', { so: 'SO-5002', carrier: 'UPS' }, OPS);
  assert.equal(sh.status, 'shipped');
  assert.equal(sh.carrier, 'UPS');
  assert.match(sh.note, /UPS is not hooked up yet/);
  assert.equal(p.stock('SHAFT-300').onHand, 3);
  assert.equal(p.r('listShipments', { so: 'SO-5002' }).shipments.length, 1);
  assert.equal(p.audit(), n + 1);
  fails(() => p.w('shipOrder', { so: 'SO-5002' }, OPS), 409, /is shipped/);
  fails(() => p.w('shipOrder', { so: 'SO-5001', carrier: 'Pony Express' }, OPS), 400, /carrier must be one of: UPS/);
});

test('T-so-2 shipping more than ordered is rejected', () => {
  const p = plant();
  fails(() => p.w('shipOrder', { so: 'SO-5002', lines: [{ sku: 'SHAFT-300', qty: 13 }] }, OPS), 409, /more than the 12 still open/);
});

test('T-so-3 shipping with not enough stock is rejected and nothing changes', () => {
  const p = plant();
  const so = p.w('createSalesOrder', { customer: 'Example Industrial LLC', lines: [{ sku: 'SHAFT-300', qty: 10 }, { sku: 'AERO-PIN-200', qty: 5 }] }, OPS);
  fails(() => p.w('shipOrder', { so: so.so }, OPS), 409, /Not enough AERO-PIN-200/);
  assert.equal(p.stock('SHAFT-300').onHand, 15);
  assert.equal(p.r('getSalesOrder', { so: so.so }).status, 'open');
});

test('T-so-4 a partial ship leaves status partial and the rest open', () => {
  const p = plant();
  const sh = p.w('shipOrder', { so: 'SO-5002', lines: [{ sku: 'SHAFT-300', qty: 5 }] }, OPS);
  assert.equal(sh.status, 'partial');
  const so = p.r('getSalesOrder', { so: 'SO-5002' });
  assert.equal(so.lines[0].shipped, 5);
  assert.equal(p.r('late').rows.find((r) => r.id === 'SO-5002').open, '7 SHAFT-300');
  assert.equal(p.w('shipOrder', { so: 'SO-5002' }, OPS).status, 'shipped');
});

test('T-so-5 the pick list suggests the oldest lot first', () => {
  const p = plant();
  // A newer lot whose name sorts first must still come after the older lots.
  p.w('receivePo', { po: 'PO-1001', lines: [{ sku: 'AL6061-BAR-1.0', qty: 1, lot: 'A-0001' }] });
  p.w('transferStock', { sku: 'AL6061-BAR-1.0', qty: 144, from: 'QA-HOLD', to: 'BAR-RACK', lot: 'A-0001' }, { reason: 'Mill cert checked' });
  const so = p.w('createSalesOrder', { customer: 'INDCO', lines: [{ sku: 'AL6061-BAR-1.0', qty: 700 }] });
  assert.deepEqual(p.r('pickList', { so: so.so }).lines.map((l) => `${l.lot}:${l.qty}`), ['H-24117:360', 'H-24203:288', 'A-0001:52']);
});

test('T-so-6 a lot can be traced to every shipment and customer that got it', () => {
  const p = plant();
  const so = p.w('createSalesOrder', { customer: 'AEROCO', lines: [{ sku: 'AERO-PIN-200', qty: 20 }] }, OPS);
  const wo = p.w('createWorkOrder', { sku: 'AERO-PIN-200', qty: 20, release: true }, OPS);
  for (let i = 0; i < 3; i++) p.w('moveWorkOrder', { wo: wo.wo, to: 'in_progress' }, OPS);
  p.w('moveWorkOrder', { wo: wo.wo, to: 'done' }, OPS);
  p.w('shipOrder', { so: so.so, lines: [{ sku: 'AERO-PIN-200', qty: 8 }] }, OPS);
  p.w('shipOrder', { so: so.so }, OPS);
  p.w('shipOrder', { so: 'SO-5001' }, OPS);
  // Raw bar lot -> the pins made from it -> both shipments to the customer.
  const bar = p.r('traceLot', { lot: 'H-88120' });
  assert.deepEqual(bar.usedBy, [wo.wo]);
  assert.deepEqual(bar.lots, ['H-88120', wo.wo]);
  assert.deepEqual(bar.shipments.map((s) => `${s.shipment}:${s.customer}:${s.qty}`), ['SH-1001:AEROCO:8', 'SH-1002:AEROCO:12']);
  assert.deepEqual(bar.customers, ['AEROCO']);
  assert.deepEqual(p.r('traceLot', { lot: wo.wo }).madeFrom, ['H-88120']);
  assert.deepEqual(p.r('traceLot', { lot: 'WO-2990' }).shipments.map((s) => s.so), ['SO-5001']);
  fails(() => p.r('traceLot', { lot: 'NOPE' }), 404);
});

// ---------------------------------------------------------------- labels

test('T-label-1 an item label is ZPL from ^XA to ^XZ with the SKU in a ^BC barcode', () => {
  const p = plant();
  const job = p.w('printLabels', { kind: 'item', ref: 'shaft-300', copies: 3 }, OPS);
  assert.match(job.zpl, /^\^XA\^CI28\^PW812\^LL1218/);
  assert.match(job.zpl, /\^XZ$/);
  assert.match(job.zpl, /\^BCN,160,Y,N,N\^FDSHAFT-300\^FS/);
  assert.match(job.zpl, /\^PQ3\^XZ$/);
  assert.equal(job.printer, 'receiving');
  assert.equal(p.w('printLabels', { kind: 'location', ref: 'BAR-RACK', format: 'zpl' }).zpl.includes('^FDBAR-RACK^FS'), true);
});

test('T-label-2 data with ^ or ~ cannot inject ZPL commands', () => {
  const p = plant();
  p.w('createItem', { sku: 'EVIL-1', name: 'Bad ^XZ^XA~JA~JR name', type: 'part', uom: 'ea' });
  const z = p.w('printLabels', { kind: 'item', ref: 'EVIL-1' }).zpl;
  assert.equal(z.match(/\^XA/g).length, 1);
  assert.equal(z.match(/\^XZ/g).length, 1);
  assert.equal(z.includes('~'), false);
});

test('T-label-3 GS1-128 puts (01), (10) and (21) in order with the FNC1 separators', () => {
  const g = gs1Zpl({ gtin: '00012345678905', lot: 'L1', serial: 'S1' });
  assert.equal(g.data, '>;>80100012345678905>610L1>821S1');
  assert.equal(g.human, '(01)00012345678905(10)L1(21)S1');
  assert.throws(() => gs1Zpl({ gtin: '123' }));
  const p = plant({ labels: { gs1: true } });
  p.w('createItem', { sku: 'AERO-NUT-1', name: 'Nut', type: 'part', uom: 'ea', gtin: '00012345678905' });
  p.w('adjustStock', { sku: 'AERO-NUT-1', location: 'BIN-A', lot: 'N-1', countTo: 10 }, { reason: 'count' });
  assert.match(p.w('printLabels', { kind: 'lot', ref: 'N-1' }).zpl, /\^FD>;>80100012345678905>610N-1\^FS/);
});

test('T-label-4 printing for an unknown lot is rejected', () => {
  const p = plant();
  fails(() => p.w('printLabels', { kind: 'lot', ref: 'NOPE' }, OPS), 404, /No lot NOPE in stock/);
  fails(() => p.w('printLabels', { kind: 'shipment', ref: 'SH-9' }, OPS), 404);
  fails(() => p.w('printLabels', { kind: 'item', ref: 'SHAFT-300', printer: 'office' }, OPS), 400, /printer must be one of/);
  // A reprint is a new job and needs a reason.
  p.w('printLabels', { kind: 'item', ref: 'SHAFT-300' });
  fails(() => p.w('printLabels', { kind: 'item', ref: 'SHAFT-300' }, { reason: '' }), 400, /needs a reason/);
  assert.equal(p.w('printLabels', { kind: 'item', ref: 'SHAFT-300' }, { reason: 'Label got wet' }).reprint, true);
});

test('T-label-5 PDF output has one page per copy at the label size', async () => {
  const app = await serve();
  try {
    const job = await app.call('POST', '/labels/print', { kind: 'item', ref: 'AERO-PIN-200', copies: 3, format: 'pdf' }, asOps);
    assert.equal(job.status, 200);
    const out = await app.call('GET', `/labels/jobs/${job.data.job}/output`);
    assert.equal(out.headers.get('content-type'), 'application/pdf');
    const text = out.data.toString('latin1');
    assert.ok(text.startsWith('%PDF-1.4'));
    assert.ok(text.trimEnd().endsWith('%%EOF'));
    assert.equal(text.match(/\/Type \/Page /g).length, 3);
    assert.equal(text.match(/\/MediaBox \[0 0 288 432\]/g).length, 3);
    const zplOut = await app.call('GET', `/labels/jobs/${job.data.job}/output?format=zpl`);
    assert.match(zplOut.data.toString(), /\^PQ3\^XZ$/);
  } finally {
    await app.close();
  }
});

test('labels: the Code 128 table is whole and checks out', () => {
  assert.equal(CODE128.length, 107);
  assert.equal(new Set(CODE128).size, 107);
  CODE128.forEach((p, i) => {
    const w = [...p].map(Number);
    assert.equal(w.reduce((a, b) => a + b, 0), i === 106 ? 13 : 11, `symbol ${i}`);
    assert.equal(w.filter((_, j) => j % 2 === 0).reduce((a, b) => a + b, 0) % 2, 0, `symbol ${i} bar parity`);
  });
  // PJJ123C: (104 + 48*1 + 42*2 + 42*3 + 17*4 + 18*5 + 19*6 + 35*7) mod 103 = 55.
  const widths = code128Widths('PJJ123C');
  assert.equal(widths.slice(0, 6).join(''), CODE128[104]);
  assert.equal(widths.slice(-13, -7).join(''), CODE128[55]);
  assert.equal(widths.slice(-7).join(''), CODE128[106]);
});

// ---------------------------------------------------------------- invoices

function shippedPlant(patch) {
  const p = plant(patch);
  p.w('shipOrder', { so: 'SO-5002' }, OPS);
  return p;
}

test('T-bill-1 invoicing a shipment copies its lines and prices, and totals add up to the cent', () => {
  const p = shippedPlant();
  const inv = p.w('createInvoice', { shipment: 'SH-1001' });
  assert.deepEqual(inv.lines, [{ sku: 'SHAFT-300', qty: 12, priceCents: 6400, totalCents: 76800, taxCents: 0 }]);
  assert.equal(inv.totalCents, 76800);
  assert.equal(inv.due, '2026-07-15');
  fails(() => p.w('createInvoice', { shipment: 'SH-1001' }), 409, /already on an invoice/);
  // With sales tax, each line rounds, then the lines add up.
  const t = plant({ invoices: { taxRatePct: 7.25 } });
  t.w('createCustomer', { code: 'SHOP', name: 'Taxed Shop', shipTo: ['1 Main St'] });
  t.w('createSalesOrder', { customer: 'SHOP', lines: [{ sku: 'SHAFT-300', qty: 3, price: 19.99 }, { sku: 'AERO-BRKT-100', qty: 1, price: 0.07 }] });
  const sh = t.w('shipOrder', { so: 'SO-5003' });
  const x = t.w('createInvoice', { shipment: sh.shipment });
  assert.deepEqual(x.lines.map((l) => [l.totalCents, l.taxCents]), [[5997, 435], [7, 1]]);
  assert.equal(x.subtotalCents, 6004);
  assert.equal(x.taxCents, 436);
  assert.equal(x.totalCents, 6440);
});

test('T-bill-2 invoicing more than shipped is rejected', () => {
  const p = plant();
  p.w('shipOrder', { so: 'SO-5002', lines: [{ sku: 'SHAFT-300', qty: 4 }] }, OPS);
  fails(() => p.w('createInvoice', { so: 'SO-5002', lines: [{ sku: 'SHAFT-300', qty: 5 }] }), 409, /more than the 4 shipped/);
  p.w('createInvoice', { so: 'SO-5002', lines: [{ sku: 'SHAFT-300', qty: 3 }] });
  fails(() => p.w('createInvoice', { so: 'SO-5002', lines: [{ sku: 'SHAFT-300', qty: 2 }] }), 409, /3 already invoiced/);
});

test('T-bill-3 a posted invoice cannot be edited; void needs a reason and no payments', () => {
  const p = shippedPlant();
  const inv = p.w('createInvoice', { shipment: 'SH-1001' });
  assert.equal(p.w('updateInvoice', { invoice: inv.id, notes: 'Thanks' }).notes, 'Thanks');
  const posted = p.w('postInvoice', { invoice: inv.id });
  assert.equal(posted.number, 'INV-2026-0001');
  assert.equal(p.r('getSalesOrder', { so: 'SO-5002' }).status, 'invoiced');
  fails(() => p.w('updateInvoice', { invoice: posted.number, notes: 'x' }), 409, /never edited/);
  fails(() => p.w('voidInvoice', { invoice: posted.number }, { reason: '' }), 400, /needs a reason/);
  p.w('recordPayment', { invoice: posted.number, amount: 1 });
  fails(() => p.w('voidInvoice', { invoice: posted.number }, { reason: 'Wrong price' }), 409, /with payments/);
  // Numbers have no gaps: the next posted invoice is 0002.
  const p2 = shippedPlant();
  p2.w('postInvoice', { invoice: p2.w('createInvoice', { shipment: 'SH-1001' }).id });
  p2.w('shipOrder', { so: 'SO-5001' });
  assert.equal(p2.w('postInvoice', { invoice: p2.w('createInvoice', { shipment: 'SH-1002' }).id }).number, 'INV-2026-0002');
});

test('T-bill-4 payments reduce the balance; overpaying is rejected', () => {
  const p = shippedPlant();
  const inv = p.w('postInvoice', { invoice: p.w('createInvoice', { shipment: 'SH-1001' }).id });
  const a = p.w('recordPayment', { invoice: inv.number, amount: 500, method: 'check', ref: '1042' });
  assert.equal(a.balanceCents, 26800);
  assert.equal(a.status, 'partially_paid');
  fails(() => p.w('recordPayment', { invoice: inv.number, amount: 268.01 }), 409, /more than the \$268\.00 still owed/);
  assert.equal(p.w('recordPayment', { invoice: inv.number, amount: 268 }).status, 'paid');
});

test('T-bill-5 the ops agent gets 403 on post, void and payment', async () => {
  const p = shippedPlant();
  const draft = p.w('createInvoice', { shipment: 'SH-1001' });
  for (const [op, input] of [['postInvoice', { invoice: draft.id }], ['voidInvoice', { invoice: draft.id }], ['recordPayment', { invoice: draft.id, amount: 1 }], ['createInvoice', { shipment: 'SH-1001' }]]) fails(() => p.w(op, input, OPS), 403, /ops-agent role can't/);
  assert.equal(p.r('getInvoice', { invoice: draft.id }, { role: 'ops-agent' }).status, 'draft');
  // Over HTTP the MCP actor can't claim a stronger role.
  const app = await serve();
  try {
    const r = await app.call('POST', '/invoices', { shipment: 'SH-1' }, { ...asOps, 'X-Role': 'owner' });
    assert.equal(r.status, 403);
  } finally {
    await app.close();
  }
});

// ---------------------------------------------------------------- the dashboard

test('dashboard: one page, no outside files, a hamburger menu on small screens', async () => {
  const app = await serve();
  try {
    const res = await fetch(`${app.url}/`);
    const html = await res.text();
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/html/);
    assert.match(html, /id="menu" aria-label="Open menu"/);
    assert.match(html, /@media \(max-width: 720px\)[\s\S]*#menu \{ display:block; \}/);
    assert.doesNotMatch(html, /(src|href)="https?:/);
    assert.doesNotMatch(html, /innerHTML/);
    const d = (await app.call('GET', '/dashboard')).data;
    assert.equal(d.plant, 'Example Machine Shop');
    assert.equal(d.late.filter((r) => r.late).length, 3);
  } finally {
    await app.close();
  }
});
