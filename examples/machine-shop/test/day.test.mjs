// The scripted day, end to end: the real app on a free port, the real MCP ops server over stdio
// (http adapter), and the day's tool calls. No network beyond 127.0.0.1.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runDemo } from '../demo/run-demo.mjs';
import { startApp, stopChild, alive } from '../demo/processes.mjs';
import { connectMcp } from '../demo/mcp-client.mjs';
import { loadConfig } from '../app/config.mjs';
import { openStore } from '../app/store.mjs';
import { createErp } from '../app/erp.mjs';

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** A private copy of the example, so tests never share a data file. */
function copy() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'machine-shop-'));
  for (const sub of ['app', 'demo', path.join('ops', 'mcp')]) {
    fs.mkdirSync(path.join(dir, sub), { recursive: true });
    for (const f of fs.readdirSync(path.join(HERE, sub))) if (f.endsWith('.mjs') || f.endsWith('.md')) fs.copyFileSync(path.join(HERE, sub, f), path.join(dir, sub, f));
  }
  fs.copyFileSync(path.join(HERE, 'erp.config.json'), path.join(dir, 'erp.config.json'));
  return dir;
}
const rm = (dir) => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });

test('day: the scripted day runs over stdio MCP against the real app, then everything stops', async () => {
  const dir = copy();
  try {
    const lines = [];
    const r = await runDemo({ dir, log: (l) => lines.push(l) });
    assert.equal(r.ok, true, r.error);
    const out = lines.join('\n');
    assert.match(out, /connected \(11 tools\)/);
    assert.match(out, /07:00 {2}What's late\? 3 things: PO-1001/);
    assert.match(out, /All of it went to QA-HOLD/);
    assert.match(out, /Tried to receive PO-1001 again: refused .* Nothing changed\./);
    assert.match(out, /WO-3002 done: 25 good, lot WO-3002 in FG-01\. Used 75 in of STL4140-BAR-1\.5 lot H-88120/);
    assert.match(out, /Shipped SO-5003 to Example Aerospace Co\. on SH-1003: 25 AERO-PIN-200 lot WO-3002/);
    assert.match(out, /What's late now\? WO-3001 \(in_progress, 1 day\)\./);
    assert.match(out, /Claude made 16 changes today/);
    assert.equal(r.result.changes, 16);
    assert.deepEqual(r.result.shipments, ['SH-1001', 'SH-1002', 'SH-1003']);
    assert.doesNotMatch(out, /[0-9a-f]{48}/, 'the run token is never printed');

    // Both processes are gone (the same check works on Windows).
    assert.equal(alive(r.pids.app), false);
    assert.equal(alive(r.pids.mcp), false);

    // The books balance, and the audit log says who did what and why.
    const store = openStore({ file: path.join(dir, 'data', 'erp.json') });
    const erp = createErp({ config: loadConfig(path.join(dir, 'erp.config.json')), store });
    assert.deepEqual(erp.verify(), []);
    const stock = (sku) => erp.read('getStock', { sku }, { role: 'owner' });
    assert.equal(stock('STL4140-BAR-1.5').available, 432 - 75);
    assert.equal(stock('STL4140-BAR-1.5').onHold, 864);
    assert.equal(stock('SHAFT-300').onHand, 3);
    assert.equal(stock('AERO-PIN-200').onHand, 0);
    const byClaude = store.read().audit.filter((a) => a.actor === 'mcp:ops');
    assert.equal(byClaude.length, 16);
    assert.ok(byClaude.every((a) => a.role === 'ops-agent' && a.reason && a.reason.length >= 3 && a.requestId));
    assert.deepEqual(erp.read('traceLot', { lot: 'H-88120' }, { role: 'owner' }).customers, ['AEROCO']);
  } finally {
    rm(dir);
  }
});

test('day: Claude over MCP gets tool errors it can fix, and the app enforces the rules', async () => {
  const dir = copy();
  const app = await startApp({ cwd: dir, env: { ERP_DATA: path.join(dir, 'data', 'erp.json'), ERP_API_TOKEN: 'test-token-1234567890' } });
  let mcp;
  try {
    mcp = await connectMcp({ server: path.join('ops', 'mcp', 'server.mjs'), cwd: dir, env: { OPS_ADAPTER: 'http', OPS_API_URL: `${app.url}/api`, OPS_API_TOKEN: 'test-token-1234567890' } });
    assert.equal(mcp.tools.length, 11);
    const noReason = await mcp.call('ship_order', { so: 'SO-5002' });
    assert.equal(noReason.ok, false);
    assert.match(noReason.text, /needs a "reason"/);
    const short = await mcp.call('ship_order', { so: 'SO-5002', lines: [{ sku: 'SHAFT-300', qty: 99 }], reason: 'try it' });
    assert.equal(short.ok, false);
    assert.match(short.text, /The app said 409: SHAFT-300: shipping 99 is more than the 12 still open/);
    const unknown = await mcp.call('create_sales_order', { customer: 'Nobody Inc', lines: [{ sku: 'SHAFT-300', qty: 1 }], reason: 'test' });
    assert.match(unknown.text, /No customer Nobody Inc\. Customers: AEROCO \(Example Aerospace Co\.\), INDCO/);
    const items = await mcp.call('list_items', { query: 'aero', limit: 10 });
    assert.deepEqual(items.data.items.map((i) => i.sku), ['AERO-BRKT-100', 'AERO-PIN-200']);
    const audit = await mcp.call('search_audit', { actor: 'mcp:ops' });
    assert.equal(audit.data.count, 0, 'refused writes leave no audit entries');
    // Without the token the app refuses the call, and the error never shows the token.
    const res = await fetch(`${app.url}/api/items`);
    assert.equal(res.status, 401);
    assert.ok(!JSON.stringify(await res.json()).includes('test-token'));
  } finally {
    if (mcp) await mcp.close();
    await stopChild(app.child);
    rm(dir);
  }
});

test('processes: stopChild ends a polite child by closing stdin, and kills one that ignores it', async () => {
  const polite = spawn(process.execPath, ['-e', 'process.stdin.on("end", () => process.exit(0)); process.stdin.resume();'], { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
  const stubborn = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
  assert.deepEqual(await stopChild(polite), { forced: false });
  assert.deepEqual(await stopChild(stubborn, { graceMs: 500 }), { forced: true });
  assert.equal(alive(polite.pid), false);
  assert.equal(alive(stubborn.pid), false);
  assert.deepEqual(await stopChild(stubborn), { forced: false }, 'stopping a stopped child is a no-op');
});

test('processes: the app stops on its own when the parent closes its stdin', async () => {
  const dir = copy();
  try {
    const app = await startApp({ cwd: dir, env: { ERP_DATA: path.join(dir, 'data', 'erp.json') } });
    assert.equal((await fetch(`${app.url}/api/health`)).status, 200);
    assert.deepEqual(await stopChild(app.child), { forced: false });
    assert.equal(alive(app.child.pid), false);
  } finally {
    rm(dir);
  }
});
