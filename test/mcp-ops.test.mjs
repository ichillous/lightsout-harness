// The MCP ops-server template, driven over real stdio with the in-memory adapter. No network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { ROOT } from './helpers.mjs';
import { createServer, redactor, secretValues } from '../harness/templates/mcp-ops/server.mjs';
import { createHttpAdapter, createMemoryAdapter, zplLabel } from '../harness/templates/mcp-ops/adapter.mjs';
import { validate } from '../harness/templates/mcp-ops/schema.mjs';
import { TOOLS } from '../harness/templates/mcp-ops/tools.mjs';

const TPL = path.join(ROOT, 'harness', 'templates', 'mcp-ops');
const SERVER = path.join(TPL, 'server.mjs');
const TOOL_NAMES = ['list_items', 'get_stock', 'receive_po', 'create_work_order', 'move_work_order', 'create_sales_order', 'ship_order', 'print_labels', 'whats_late', 'search_audit', 'connection_status'];
const WRITES = ['receive_po', 'create_work_order', 'move_work_order', 'create_sales_order', 'ship_order', 'print_labels'];

/** Start the server as a child process and talk JSON-RPC to it, one message per line. */
function startServer(env = {}) {
  const child = spawn(process.execPath, [SERVER], { env: { ...process.env, OPS_ADAPTER: 'memory', ...env }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const waiting = new Map();
  const lines = [];
  let stderr = '';
  let buf = '';
  child.stderr.on('data', (d) => (stderr += d));
  child.stdin.on('error', () => {});
  child.stdout.on('data', (d) => {
    buf += d.toString();
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      lines.push(line);
      const msg = JSON.parse(line);
      const key = msg.id === null ? 'null' : msg.id;
      const w = waiting.get(key);
      if (w) {
        waiting.delete(key);
        w(msg);
      }
    }
  });
  let nextId = 1;
  const wait = (key) => new Promise((resolve) => waiting.set(key, resolve));
  const api = {
    child,
    lines,
    stderr: () => stderr,
    raw(text, key) {
      const p = key === undefined ? null : wait(key);
      child.stdin.write(`${text}\n`);
      return p;
    },
    rpc(method, params) {
      const id = nextId++;
      const p = wait(id);
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      return p;
    },
    notify(method, params) {
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
    },
    async call(name, args) {
      const r = await api.rpc('tools/call', { name, arguments: args });
      return r.result || r;
    },
    async init() {
      const r = await api.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
      api.notify('notifications/initialized');
      return r;
    },
    stop() {
      return new Promise((resolve) => {
        child.on('close', resolve);
        child.stdin.end();
      });
    }
  };
  return api;
}

const auditCount = async (s) => (await s.call('search_audit', { limit: 500 })).structuredContent.count;

test('mcp: handshake, version negotiation, ping, and notifications get no answer', async () => {
  const s = startServer();
  try {
    const init = await s.init();
    assert.equal(init.jsonrpc, '2.0');
    assert.equal(init.result.protocolVersion, '2025-06-18');
    assert.deepEqual(init.result.capabilities, { tools: { listChanged: false } });
    assert.equal(init.result.serverInfo.name, 'lightsout-ops');
    assert.match(init.result.instructions, /reason/);
    const old = await s.rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'old', version: '1' } });
    assert.equal(old.result.protocolVersion, '2024-11-05');
    const future = await s.rpc('initialize', { protocolVersion: '2099-01-01', capabilities: {}, clientInfo: { name: 'new', version: '1' } });
    assert.equal(future.result.protocolVersion, '2025-06-18');
    const before = s.lines.length;
    s.notify('notifications/cancelled', { requestId: 99 });
    const pong = await s.rpc('ping');
    assert.deepEqual(pong.result, {});
    assert.equal(s.lines.length, before + 1, 'notifications must not get a response');
    // stdout carries only JSON-RPC messages; the ready line went to stderr.
    assert.ok(s.lines.every((l) => JSON.parse(l).jsonrpc === '2.0'));
    assert.match(s.stderr(), /ready: 11 tools, memory adapter/);
  } finally {
    await s.stop();
  }
});

test('mcp: tools/list has the 11 ERP tools; writes require a reason, reads are read-only', async () => {
  const s = startServer();
  try {
    await s.init();
    const { result } = await s.rpc('tools/list', {});
    assert.deepEqual(result.tools.map((t) => t.name).sort(), [...TOOL_NAMES].sort());
    for (const t of result.tools) {
      assert.equal(t.inputSchema.type, 'object', t.name);
      assert.equal(t.inputSchema.additionalProperties, false, t.name);
      assert.ok(t.description && t.title, t.name);
      const write = WRITES.includes(t.name);
      assert.equal(t.annotations.readOnlyHint, !write, t.name);
      assert.equal((t.inputSchema.required || []).includes('reason'), write, t.name);
      if (write) assert.equal(t.inputSchema.properties.reason.type, 'string');
    }
  } finally {
    await s.stop();
  }
});

test('mcp: every tool works end to end, and each write lands in the audit log with its reason', async () => {
  const s = startServer();
  try {
    await s.init();
    const items = await s.call('list_items', { query: 'brkt' });
    assert.equal(items.isError, undefined);
    assert.deepEqual(items.structuredContent.items.map((i) => i.sku), ['BRKT-100']);
    assert.equal(JSON.parse(items.content[0].text).items[0].onHand, 40);

    const stock = await s.call('get_stock', { sku: 'AL6061-BAR' });
    assert.equal(stock.structuredContent.onHand, 20);

    const rcv = await s.call('receive_po', { po: 'PO-1001', lines: [{ sku: 'AL6061-BAR', qty: 50, location: 'RM-A1', lot: 'L2412' }, { sku: 'SCREW-M5', qty: 1000 }], reason: 'Truck from Metals Supply arrived' });
    assert.equal(rcv.isError, undefined, JSON.stringify(rcv));
    assert.equal(rcv.structuredContent.status, 'received');
    assert.equal((await s.call('get_stock', { sku: 'AL6061-BAR' })).structuredContent.onHand, 70);

    const wo = await s.call('create_work_order', { sku: 'BRKT-100', qty: 10, due: '2027-01-10', reason: 'Restock brackets' });
    const woId = wo.structuredContent.wo;
    assert.equal(wo.structuredContent.status, 'planned');
    for (const to of ['released', 'in_progress']) assert.equal((await s.call('move_work_order', { wo: woId, to, reason: 'Floor schedule' })).structuredContent.status, to);
    const done = await s.call('move_work_order', { wo: woId, to: 'done', qtyGood: 9, qtyScrap: 1, reason: 'Run finished, one scrapped for a burr' });
    assert.equal(done.structuredContent.status, 'done');
    // Backflush: 10 x 0.25 bar = 2.5 bars, 10 x 4 screws = 40 screws; 9 good brackets added.
    assert.equal((await s.call('get_stock', { sku: 'AL6061-BAR' })).structuredContent.onHand, 67.5);
    assert.equal((await s.call('get_stock', { sku: 'SCREW-M5' })).structuredContent.onHand, 1460);
    assert.equal((await s.call('get_stock', { sku: 'BRKT-100' })).structuredContent.onHand, 49);

    const so = await s.call('create_sales_order', { customer: 'ACME Pumps', due: '2027-01-05', lines: [{ sku: 'BRKT-100', qty: 5, price: 12.5 }], reason: 'Phone order' });
    const soId = so.structuredContent.so;
    const ship = await s.call('ship_order', { so: soId, carrier: 'UPS', tracking: '1Z999', reason: 'Picked up today' });
    assert.equal(ship.structuredContent.status, 'shipped');
    assert.equal((await s.call('get_stock', { sku: 'BRKT-100' })).structuredContent.onHand, 44);

    const lbl = await s.call('print_labels', { kind: 'shipment', ref: ship.structuredContent.shipment, copies: 2, reason: 'Box labels' });
    assert.match(lbl.structuredContent.zpl, /^\^XA.*\^BCN.*\^PQ2\^XZ$/);
    const pdf = await s.call('print_labels', { kind: 'item', ref: 'BRKT-100', format: 'pdf', reason: 'Bin label' });
    assert.equal(pdf.structuredContent.format, 'pdf');

    const late = await s.call('whats_late', { asOf: '2026-12-23' });
    assert.deepEqual(late.structuredContent.rows.map((r) => r.id).sort(), ['SO-5001', 'WO-3001']);
    const soon = await s.call('whats_late', { asOf: '2026-12-23', horizonDays: 30 });
    assert.ok(soon.structuredContent.rows.some((r) => r.id === 'SO-5002' && r.late === false && r.daysLate === -23));

    const audit = await s.call('search_audit', { limit: 100 });
    const entries = audit.structuredContent.entries;
    assert.equal(entries.length, 9);
    assert.ok(entries.every((e) => e.reason && e.actor === 'mcp:ops' && e.at && e.requestId));
    assert.equal(entries[0].tool, 'print_labels', 'newest first');
    assert.deepEqual([...new Set(entries.map((e) => e.tool))].sort(), [...WRITES].sort());
    const byPo = await s.call('search_audit', { id: 'PO-1001' });
    assert.equal(byPo.structuredContent.entries[0].reason, 'Truck from Metals Supply arrived');
    const byText = await s.call('search_audit', { text: 'burr' });
    assert.equal(byText.structuredContent.count, 1);
  } finally {
    await s.stop();
  }
});

test('mcp: reads never write, a missing or blank reason is refused, and refused writes change nothing', async () => {
  const s = startServer();
  try {
    await s.init();
    assert.equal(await auditCount(s), 0);
    for (const [name, args] of [['list_items', {}], ['get_stock', { sku: 'SCREW-M5' }], ['whats_late', {}], ['search_audit', {}]]) assert.equal((await s.call(name, args)).isError, undefined, name);
    assert.equal(await auditCount(s), 0);

    const good = {
      receive_po: { po: 'PO-1001', lines: [{ sku: 'SCREW-M5', qty: 1 }] },
      create_work_order: { sku: 'BRKT-100', qty: 1 },
      move_work_order: { wo: 'WO-3001', to: 'in_progress' },
      create_sales_order: { customer: 'X', lines: [{ sku: 'BRKT-100', qty: 1 }] },
      ship_order: { so: 'SO-5001' },
      print_labels: { kind: 'item', ref: 'BRKT-100' }
    };
    for (const name of WRITES) {
      const r = await s.call(name, good[name]);
      assert.equal(r.isError, true, name);
      assert.match(r.content[0].text, /needs a "reason"/, name);
      const blank = await s.call(name, { ...good[name], reason: '   ' });
      assert.equal(blank.isError, true, name);
    }
    assert.equal(await auditCount(s), 0);
    assert.equal((await s.call('get_stock', { sku: 'SCREW-M5' })).structuredContent.onHand, 500);
  } finally {
    await s.stop();
  }
});

test('mcp: bad input and broken business rules are tool errors, and nothing half-happens', async () => {
  const s = startServer();
  try {
    await s.init();
    const neg = await s.call('receive_po', { po: 'PO-1001', lines: [{ sku: 'SCREW-M5', qty: -5 }], reason: 'test' });
    assert.equal(neg.isError, true);
    assert.match(neg.content[0].text, /input\.lines\[0\]\.qty must be more than 0/);
    const extra = await s.call('list_items', { query: 'x', drop: 'table' });
    assert.match(extra.content[0].text, /input\.drop is not allowed/);
    const typ = await s.call('list_items', { limit: 'ten' });
    assert.match(typ.content[0].text, /input\.limit must be a whole number/);
    const date = await s.call('whats_late', { asOf: '12/23/2026' });
    assert.match(date.content[0].text, /date like/);
    const en = await s.call('move_work_order', { wo: 'WO-3001', to: 'shipped', reason: 'x'.repeat(5) });
    assert.match(en.content[0].text, /must be one of/);
    const notObj = await s.call('get_stock', 'SCREW-M5');
    assert.equal(notObj.isError, true);

    // Over-receipt: 1000 ordered, 5% tolerance -> 1050 max. The good first line must roll back too.
    const over = await s.call('receive_po', { po: 'PO-1001', lines: [{ sku: 'AL6061-BAR', qty: 10, lot: 'L1' }, { sku: 'SCREW-M5', qty: 1100 }], reason: 'Count from the dock' });
    assert.equal(over.isError, true);
    assert.match(over.content[0].text, /most allowed 1050/);
    assert.equal((await s.call('get_stock', { sku: 'AL6061-BAR' })).structuredContent.onHand, 20);
    const noLot = await s.call('receive_po', { po: 'PO-1001', lines: [{ sku: 'AL6061-BAR', qty: 1 }], reason: 'dock' });
    assert.match(noLot.content[0].text, /lot-tracked/);
    // Shipping more than is on hand never drives stock negative.
    const big = await s.call('create_sales_order', { customer: 'Big', lines: [{ sku: 'BRKT-100', qty: 500 }], reason: 'Big order' });
    const short = await s.call('ship_order', { so: big.structuredContent.so, reason: 'try' });
    assert.match(short.content[0].text, /Not enough BRKT-100/);
    assert.equal((await s.call('get_stock', { sku: 'BRKT-100' })).structuredContent.onHand, 40);
    // State machine: released -> done is not a move.
    const skip = await s.call('move_work_order', { wo: 'WO-3001', to: 'done', reason: 'skip ahead' });
    assert.match(skip.content[0].text, /can move to: in_progress, planned, cancelled/);
    const unknown = await s.call('get_stock', { sku: 'NOPE' });
    assert.match(unknown.content[0].text, /No item with SKU NOPE/);
    // Only the sales order landed in the audit log.
    assert.equal(await auditCount(s), 1);
  } finally {
    await s.stop();
  }
});

test('mcp: protocol errors are JSON-RPC errors and the server keeps running', async () => {
  const s = startServer();
  try {
    await s.init();
    const parse = await s.raw('{not json', 'null');
    assert.equal(parse.error.code, -32700);
    const method = await s.rpc('resources/list', {});
    assert.equal(method.error.code, -32601);
    const tool = await s.rpc('tools/call', { name: 'drop_database', arguments: {} });
    assert.equal(tool.error.code, -32602);
    const batch = await s.raw(JSON.stringify([{ jsonrpc: '2.0', id: 50, method: 'ping' }]), 'null');
    assert.equal(batch.error.code, -32600);
    const bad = await s.raw(JSON.stringify({ id: 51, method: 'ping' }), 51);
    assert.equal(bad.error.code, -32600);
    assert.deepEqual((await s.rpc('ping')).result, {});
    assert.equal(s.child.exitCode, null);
  } finally {
    await s.stop();
  }
});

test('mcp: secrets in the environment never reach stdout or stderr', async () => {
  const secret = 'fake-ops-secret-value-1234567890';
  const s = startServer({ OPS_API_TOKEN: secret });
  try {
    await s.init();
    const r = await s.call('list_items', { query: secret });
    assert.equal(r.isError, undefined);
    const echoed = await s.call('get_stock', { sku: secret });
    assert.equal(echoed.isError, true);
  } finally {
    await s.stop();
  }
  assert.ok(s.lines.length >= 3);
  assert.ok(!s.lines.join('\n').includes(secret));
  assert.ok(!s.stderr().includes(secret));
  assert.ok(s.lines.join('\n').includes('[redacted]'));
});

test('http adapter: routes, audit headers, reason in the body, and the token stays out of errors', async () => {
  const token = 'fake-token-abcdefghijklmnop';
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url: String(url), init });
    if (String(url).includes('/stock')) return new Response(JSON.stringify({ error: `bad auth for Bearer ${token}` }), { status: 401 });
    return new Response(JSON.stringify({ receipt: 'R1', status: 'partial' }), { status: 201 });
  };
  const adapter = createHttpAdapter({ baseUrl: 'http://user:pw@erp.local:8080/api/', token, fetchImpl });
  const server = createServer({ adapter, redact: redactor([token, 'pw']) });
  const call = (name, args) => server.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });

  const ok = await call('receive_po', { po: 'PO 7/1', lines: [{ sku: 'A', qty: 2 }], reason: 'Dock count: 2 boxes' });
  assert.equal(ok.result.isError, undefined);
  assert.equal(ok.result.structuredContent.receipt, 'R1');
  const req = seen[0];
  assert.equal(req.url, 'http://erp.local:8080/api/purchase-orders/PO%207%2F1/receipts');
  assert.equal(req.init.method, 'POST');
  assert.equal(req.init.headers.Authorization, `Bearer ${token}`);
  assert.equal(decodeURIComponent(req.init.headers['X-Audit-Reason']), 'Dock count: 2 boxes');
  assert.equal(req.init.headers['X-Audit-Actor'], 'mcp%3Aops');
  assert.match(req.init.headers['Idempotency-Key'], /^[0-9a-f-]{36}$/);
  assert.deepEqual(JSON.parse(req.init.body), { lines: [{ sku: 'A', qty: 2 }], reason: 'Dock count: 2 boxes' });

  const bad = await call('get_stock', { sku: 'A' });
  assert.equal(bad.result.isError, true);
  assert.match(bad.result.content[0].text, /The app said 401/);
  assert.ok(!JSON.stringify(bad).includes(token));
  assert.equal(seen[1].url, 'http://erp.local:8080/api/stock?sku=A');
  assert.equal(seen[1].init.headers['X-Audit-Reason'], undefined, 'reads carry no audit headers');

  const down = createServer({ adapter: createHttpAdapter({ baseUrl: 'http://erp.local/api', token, fetchImpl: async () => { throw new Error(`ECONNREFUSED ${token}`); } }) });
  const r = await down.handle({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_items', arguments: {} } });
  assert.match(r.result.content[0].text, /Could not reach the app at http:\/\/erp\.local\/api\//);
  assert.ok(!JSON.stringify(r).includes(token));
});

test('schema, labels and secret helpers', () => {
  assert.deepEqual(validate({ type: 'object', properties: { a: { type: 'integer' } }, required: ['a'] }, { a: 1 }), []);
  assert.match(validate({ type: 'array', items: { type: 'string' }, maxItems: 1 }, ['a', 2]).join(';'), /at most 1.*\[1\] must be a string/);
  assert.equal(zplLabel('Bad ^XZ~title', 'R^1'), '^XA^CI28^PW812^LL1218^FO40,40^A0N,48,48^FDBad  XZ title^FS^FO40,120^BY3^BCN,160,Y,N,N^FDR 1^FS^PQ1^XZ');
  assert.deepEqual(secretValues({ OPS_API_TOKEN: 'abcdef', HOME: '/home/x', DB_PASSWORD: 'p@ss"w0rd', SHORT_TOKEN: 'ab' }), ['abcdef', 'p@ss"w0rd']);
  const red = redactor(['p@ss"w0rd']);
  assert.equal(red(JSON.stringify({ x: 'p@ss"w0rd' })), '{"x":"[redacted]"}');
  assert.equal(red('Authorization: Bearer abcdefghijkl'), 'Authorization: Bearer [redacted]');
  // Every tool's schema is itself checkable, and every write tool requires a reason.
  for (const t of TOOLS) assert.equal(t.write, (t.inputSchema.required || []).includes('reason'), t.name);
  const mem = createMemoryAdapter();
  assert.equal(mem.searchAudit().count, 0);
});

test('mcp smoke check: passes on the template, fails on a broken server or a missing tool', () => {
  const smoke = path.join(TPL, 'smoke.mjs');
  const ok = spawnSync(process.execPath, [smoke, SERVER, '--expect', TOOL_NAMES.join(',')], { encoding: 'utf8', timeout: 30000 });
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /mcp-smoke: ok \(11 tools, protocol 2025-06-18\)/);
  const missing = spawnSync(process.execPath, [smoke, SERVER, '--expect', 'list_items,teleport'], { encoding: 'utf8', timeout: 30000 });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /missing tools: teleport/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lightsout-smoke-'));
  try {
    const broken = path.join(dir, 'server.mjs');
    fs.writeFileSync(broken, "process.stdout.write('hello\\n');\n");
    const r = spawnSync(process.execPath, [smoke, broken], { encoding: 'utf8', timeout: 30000 });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /FAIL/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
