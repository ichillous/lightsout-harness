// The owner portal: sign-in, sessions, CSRF, rate limit, encrypted keys that never leak, devices, network,
// EDI, imports that never stop the app, and the MCP connection_status tool.
// No network: the app runs in this process on 127.0.0.1; the "printer" is a local TCP fake; UPS is never called.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from '../app/server.mjs';
import { hashPassword, verifyPassword, seal, open, loadKey } from '../app/vault.mjs';
import { parseCsv, guessMapping } from '../app/importer.mjs';
import { carrierStatus, buildUpsShipRequest, UPS_VERIFIED } from '../app/carriers.mjs';
import { TOKENS } from '../app/portal-ui.mjs';
import { createServer as createMcp } from '../ops/mcp/server.mjs';
import { createHttpAdapter } from '../ops/mcp/adapter.mjs';

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG = path.join(HERE, 'erp.config.json');
const PW = 'correct horse battery staple';
const UPS = { clientId: 'ups-client-ID-7f3a9c21', clientSecret: 'ups-SECRET-9b8c7d6e5f4a3210', accountNumber: 'A1B2C3' };

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'erp-portal-')));
const rm = (d) => fs.rmSync(d, { recursive: true, force: true, maxRetries: 3 });

async function app({ env = {}, secureCookies = false, importBatch = 50, withPassword = true } = {}) {
  const dir = tmp();
  const logs = [];
  const a = await startServer({ configFile: CONFIG, dataFile: path.join(dir, 'erp.json'), port: 0, log: (m) => logs.push(m), env: { ...env }, portal: { secureCookies, importBatch } });
  if (withPassword) await a.portal.setOwnerPassword(PW);
  return { ...a, dir, logs, done: async () => (await a.close(), rm(dir)) };
}

/** A tiny browser: keeps cookies, sends Origin on POST like a real one. */
function browser(base) {
  const jar = new Map();
  const keep = (res) => {
    for (const c of res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get('set-cookie')].filter(Boolean)) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      const v = pair.slice(i + 1);
      if (v) jar.set(pair.slice(0, i), v);
      else jar.delete(pair.slice(0, i));
    }
  };
  const cookie = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  async function go(method, p, { body, type, origin = base } = {}) {
    const headers = { Cookie: cookie() };
    if (method === 'POST' && origin) headers.Origin = origin;
    if (type) headers['Content-Type'] = type;
    const res = await fetch(base + p, { method, headers, body, redirect: 'manual' });
    keep(res);
    return { status: res.status, location: res.headers.get('location'), headers: res.headers, text: await res.text() };
  }
  const b = {
    jar,
    get: (p) => go('GET', p),
    post: (p, fields, opts = {}) => go('POST', p, { ...opts, body: new URLSearchParams(fields).toString(), type: 'application/x-www-form-urlencoded' }),
    async upload(p, fields, file) {
      const boundary = `----t${Date.now()}`;
      const parts = Object.entries(fields).map(([k, v]) => Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
      parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: ${file.type}\r\n\r\n`), Buffer.from(file.data), Buffer.from(`\r\n--${boundary}--\r\n`));
      return go('POST', p, { body: Buffer.concat(parts), type: `multipart/form-data; boundary=${boundary}` });
    },
    csrf: (html) => (/name="_csrf" value="([^"]+)"/.exec(html) || [])[1],
    async signIn(password = PW) {
      const page = await b.get('/portal/sign-in');
      const pre = (/name="_pre" value="([^"]+)"/.exec(page.text) || [])[1];
      return b.post('/portal/sign-in', { _pre: pre, password });
    },
    /** GET a page, then POST a form with its CSRF token. */
    async act(page, action, fields) {
      const t = b.csrf((await b.get(page)).text);
      return b.post(action, { _csrf: t, ...fields });
    }
  };
  return b;
}

test('portal: passwords are hashed with scrypt, salted, checked in constant time; short ones are refused', async () => {
  const h1 = await hashPassword(PW);
  const h2 = await hashPassword(PW);
  assert.match(h1, /^scrypt\$32768\$8\$1\$/);
  assert.notEqual(h1, h2, 'a new salt each time');
  assert.ok(!h1.includes(PW));
  assert.equal(await verifyPassword(PW, h1), true);
  assert.equal(await verifyPassword('wrong horse battery staple', h1), false);
  assert.equal(await verifyPassword(PW, 'garbage'), false);
  await assert.rejects(hashPassword('short'), /at least 12/);
  const { key } = loadKey({ env: {} });
  const box = seal(key, UPS.clientSecret);
  assert.equal(box.last4, '3210');
  assert.ok(!JSON.stringify(box).includes(UPS.clientSecret));
  assert.equal(open(key, box), UPS.clientSecret);
  assert.throws(() => open(loadKey({ env: {} }).key, box), 'another key cannot read it');
});

test('portal: the password is set from the terminal, never the web; sign-in, session cookie, sign-out', async () => {
  const a = await app({ withPassword: false });
  try {
    const b = browser(a.url);
    const none = await b.get('/portal/sign-in');
    assert.match(none.text, /Set the owner password first/);
    assert.match(none.text, /npm run owner-password/);
    assert.equal((await b.get('/portal')).location, '/portal/sign-in');
    await a.portal.setOwnerPassword(PW);
    // Wrong password: 401, no session.
    const bad = await b.signIn('not the right password');
    assert.equal(bad.status, 401);
    assert.ok(!b.jar.has('erp_portal'));
    // Right password: a session cookie with every flag, then the overview.
    const ok = await b.signIn();
    assert.equal(ok.status, 303);
    const set = ok.headers.getSetCookie().find((c) => c.startsWith('erp_portal='));
    assert.match(set, /HttpOnly/);
    assert.match(set, /SameSite=Strict/);
    assert.match(set, /Path=\/portal/);
    assert.doesNotMatch(set, /Secure/, 'plain http on 127.0.0.1');
    assert.ok(b.jar.get('erp_portal').length >= 43, '256-bit session id');
    const home = await b.get('/portal');
    assert.equal(home.status, 200);
    assert.match(home.text, /Setup checklist/);
    assert.match(home.headers.get('content-security-policy'), /default-src 'none'.*frame-ancestors 'none'/);
    assert.equal(home.headers.get('x-frame-options'), 'DENY');
    // A new password from the terminal signs this browser out.
    await a.portal.setOwnerPassword('another long password here');
    assert.equal((await b.get('/portal')).location, '/portal/sign-in');
    await b.signIn('another long password here');
    const out = await b.act('/portal', '/portal/sign-out', {});
    assert.equal(out.location, '/portal/sign-in');
    assert.equal((await b.get('/portal/activity')).location, '/portal/sign-in');
    const audit = a.portal.read().audit.map((x) => x.action);
    for (const want of ['owner.password.set', 'owner.sign-in.failed', 'owner.sign-in', 'owner.password.change', 'owner.sign-out']) assert.ok(audit.includes(want), want);
  } finally {
    await a.done();
  }
  const s = await app({ secureCookies: true });
  try {
    const b = browser(s.url);
    const ok = await b.signIn();
    assert.match(ok.headers.getSetCookie().find((c) => c.startsWith('erp_portal=')), /; Secure/);
  } finally {
    await s.done();
  }
});

test('T-portal-1 portal: sign-in is rate limited: after 5 wrong passwords even the right one waits', async () => {
  const a = await app();
  try {
    const b = browser(a.url);
    for (let i = 0; i < 5; i++) assert.equal((await b.signIn(`wrong password ${i}xx`)).status, 401);
    const locked = await b.signIn();
    assert.equal(locked.status, 429);
    assert.ok(Number(locked.headers.get('retry-after')) > 0);
    assert.match(locked.text, /Too many tries/);
    assert.ok(!b.jar.has('erp_portal'));
  } finally {
    await a.done();
  }
});

test('T-portal-2 portal: every form needs its CSRF token and the same origin', async () => {
  const a = await app();
  try {
    const b = browser(a.url);
    await b.signIn();
    const save = { provider: 'ups', clientId: 'x-id-12345678' };
    assert.equal((await b.post('/portal/connections/save', save)).status, 403, 'no token');
    assert.equal((await b.post('/portal/connections/save', { ...save, _csrf: 'forged' })).status, 403, 'wrong token');
    const t = b.csrf((await b.get('/portal/connections')).text);
    assert.equal((await b.post('/portal/connections/save', { ...save, _csrf: t }, { origin: 'https://evil.example' })).status, 403, 'other origin');
    assert.equal((await b.post('/portal/connections/save', { ...save, _csrf: t })).status, 303, 'the real form works');
    // The sign-in form has its own token.
    const c = browser(a.url);
    assert.equal((await c.post('/portal/sign-in', { password: PW })).status, 403);
    assert.equal(a.portal.connectionDone('ups'), false, 'one field is not a finished hookup');
  } finally {
    await a.done();
  }
});

test('T-portal-3 portal: API keys are encrypted at rest and never show up in pages, files, logs, audit logs or MCP', async () => {
  const a = await app();
  try {
    const b = browser(a.url);
    await b.signIn();
    const r = await b.act('/portal/connections', '/portal/connections/save', { provider: 'ups', ...UPS });
    assert.equal(r.status, 303);
    await b.act('/portal/connections', '/portal/connections/save', { provider: 'email', host: 'smtp.example.com', port: '587', password: 'mail-PASSWORD-abc123', from: 'shop@example.com' });
    const page = (await b.get('/portal/connections')).text;
    assert.match(page, /Saved: ••••3210/);
    assert.match(page, /Keys saved\. Shipping notes that UPS is configured/);
    assert.equal(a.portal.connectionDone('ups'), true);
    assert.equal(a.portal.secretFor('ups', 'clientSecret'), UPS.clientSecret, 'the app itself can read it back');

    // Ship with UPS hooked up: the note says a real carrier is configured; live calls stay off.
    const api = (p, init = {}) => fetch(`${a.url}/api${p}`, init).then((x) => x.json());
    const so = await api('/sales-orders', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ customer: (await api('/customers')).customers[0].code, lines: [{ sku: 'SHAFT-300', qty: 1 }] }) });
    const sh = await api(`/sales-orders/${so.so}/shipments`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.match(sh.note, /UPS is configured in the owner portal \(a real carrier\)\. Live carrier calls are off/);
    assert.equal(sh.tracking, null);

    // MCP over the real http adapter: connection_status is yes/no only.
    const mcp = createMcp({ adapter: createHttpAdapter({ baseUrl: `${a.url}/api` }) });
    await mcp.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
    const cs = (await mcp.handle({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'connection_status', arguments: {} } })).result;
    assert.equal(cs.isError, undefined);
    assert.equal(cs.structuredContent.carriers.UPS, 'hooked up');
    assert.equal(cs.structuredContent.email, 'hooked up');
    const audit = (await mcp.handle({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'search_audit', arguments: { limit: 500 } } })).result;

    const everywhere = [
      page,
      (await b.get('/portal/activity')).text,
      (await b.get('/portal')).text,
      JSON.stringify(cs),
      JSON.stringify(audit),
      JSON.stringify(await api('/connections/status')),
      JSON.stringify(await api('/audit?limit=500')),
      fs.readFileSync(path.join(a.dir, 'portal.json'), 'utf8'),
      fs.readFileSync(path.join(a.dir, 'erp.json'), 'utf8'),
      a.logs.join('\n')
    ].join('\n');
    for (const secret of [UPS.clientId, UPS.clientSecret, 'mail-PASSWORD-abc123', PW]) assert.ok(!everywhere.includes(secret), `leaked: ${secret.slice(0, 6)}...`);
    assert.ok(!JSON.stringify(cs).includes('smtp.example.com'), 'no portal settings over MCP');
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(path.join(a.dir, 'portal.json')).mode & 0o777, 0o600);
      assert.equal(fs.statSync(path.join(a.dir, 'portal.key')).mode & 0o777, 0o600);
    }
    // Remove: the keys are gone.
    await b.act('/portal/connections', '/portal/connections/remove', { provider: 'ups' });
    assert.equal(a.portal.connectionDone('ups'), false);
    assert.ok(!fs.readFileSync(path.join(a.dir, 'portal.json'), 'utf8').includes('"ups"'));
  } finally {
    await a.done();
  }
});

test('portal: the carrier adapter is off unless configured and live, is never called here, and says it is not verified', async () => {
  let called = 0;
  const fetchImpl = () => {
    called++;
    throw new Error('never call a carrier in tests');
  };
  const fakePortal = (done) => ({ connectionDone: () => done, secretFor: () => 'x' });
  assert.deepEqual({ ...carrierStatus(null, 'UPS', { env: {}, fetchImpl }), adapter: null }, { configured: false, live: false, adapter: null });
  assert.equal(carrierStatus(fakePortal(true), 'UPS', { env: {}, fetchImpl }).live, false, 'keys alone do not turn live calls on');
  const live = carrierStatus(fakePortal(true), 'UPS', { env: { ERP_CARRIER_LIVE: '1' }, fetchImpl });
  assert.equal(live.live, true);
  assert.equal(live.adapter.verified, false);
  assert.equal(UPS_VERIFIED, false);
  assert.equal(carrierStatus(fakePortal(false), 'UPS', { env: { ERP_CARRIER_LIVE: '1' }, fetchImpl }).live, false);
  const body = buildUpsShipRequest({ shipment: { so: 'SO-1', shipment: 'SH-1', customerName: 'Acme', shipTo: ['1 Main St'] }, shipper: { name: 'Shop' }, accountNumber: 'ACCT' });
  assert.equal(body.ShipmentRequest.Shipment.Shipper.ShipperNumber, 'ACCT');
  assert.equal(body.ShipmentRequest.LabelSpecification.LabelImageFormat.Code, 'ZPL');
  assert.equal(called, 0);
});

test('T-portal-4 portal: printers: a test label goes to the printer, or to a file when none answers; scanner test reads only', async () => {
  const a = await app();
  const got = [];
  const printer = net.createServer((s) => s.on('data', (d) => got.push(d.toString())));
  await new Promise((r) => printer.listen(0, '127.0.0.1', r));
  const closed = net.createServer();
  await new Promise((r) => closed.listen(0, '127.0.0.1', r));
  const deadPort = closed.address().port;
  await new Promise((r) => closed.close(r));
  try {
    const b = browser(a.url);
    await b.signIn();
    assert.equal((await b.act('/portal/devices', '/portal/devices/printer', { name: 'shipping', host: '127.0.0.1', port: String(printer.address().port), format: 'zpl' })).status, 303);
    await b.act('/portal/devices', '/portal/devices/printer', { name: 'receiving', host: '127.0.0.1', port: String(deadPort), format: 'zpl' });
    const bad = await b.act('/portal/devices', '/portal/devices/printer', { name: 'x', host: 'not a host!', port: '9100' });
    assert.equal(bad.status, 303);
    assert.match((await b.get('/portal/devices')).text, /Printer address must be an IP address/);

    await b.act('/portal/devices', '/portal/devices/printer/test', { name: 'shipping' });
    const sentPage = (await b.get('/portal/devices')).text;
    assert.match(sentPage, /Test label sent to &quot;shipping&quot;/);
    await new Promise((r) => setTimeout(r, 50));
    assert.match(got.join(''), /^\^XA[\s\S]*TEST SHIPPING[\s\S]*\^XZ/);

    await b.act('/portal/devices', '/portal/devices/printer/test', { name: 'receiving' });
    const filePage = (await b.get('/portal/devices')).text;
    assert.match(filePage, /No printer answered/);
    const files = fs.readdirSync(path.join(a.dir, 'test-prints'));
    assert.equal(files.length, 1);
    assert.match(fs.readFileSync(path.join(a.dir, 'test-prints', files[0]), 'utf8'), /^\^XA/);

    // Scanner: a keyboard-wedge scan of a real SKU.
    const before = fs.readFileSync(path.join(a.dir, 'erp.json'), 'utf8');
    const sc = await b.act('/portal/devices', '/portal/devices/scan', { scan: 'SHAFT-300\r\n' });
    assert.equal(sc.location, '/portal/devices#scanner');
    assert.match((await b.get('/portal/devices')).text, /Scanner read 9 character\(s\)[\s\S]*item SHAFT-300/);
    assert.equal(fs.readFileSync(path.join(a.dir, 'erp.json'), 'utf8'), before, 'a scan test changes nothing');
    assert.deepEqual((await (await fetch(`${a.url}/api/connections/status`)).json()).printers, { receiving: 'hooked up', shipping: 'hooked up' });
    const st = JSON.stringify(await (await fetch(`${a.url}/api/connections/status`)).json());
    assert.ok(!st.includes('127.0.0.1'), 'no printer addresses leave the portal');
  } finally {
    await new Promise((r) => printer.close(r));
    await a.done();
  }
});

test('portal: network page and the MCP check (starts the real ops server against this app)', async () => {
  const a = await app();
  try {
    const b = browser(a.url);
    await b.signIn();
    const page = (await b.get('/portal/network')).text;
    assert.ok(page.includes(a.url));
    assert.match(page, /Only this computer can open the ERP/);
    await b.act('/portal/network', '/portal/network/check-mcp', {});
    const after = (await b.get('/portal/network')).text;
    assert.match(after, /The MCP ops server answers: 11 tools, and it reaches the app/);
    assert.equal(a.portal.read().network.lastMcpCheck.ok, true);
  } finally {
    await a.done();
  }
});

test('T-portal-6 portal: EDI partners need certification until the owner marks a confirmed test; connection_status shows only yes/no and counts', async () => {
  const a = await app();
  try {
    const b = browser(a.url);
    await b.signIn();
    await b.act('/portal/edi', '/portal/edi/save', { name: 'Big Auto Co', partnerId: 'BIGAUTO01', qualifier: 'ZZ', transport: 'AS2' });
    assert.match((await b.get('/portal/edi')).text, /Needs certification/);
    assert.deepEqual((await (await fetch(`${a.url}/api/connections/status`)).json()).ediPartners, { total: 1, certified: 0 });
    await b.act('/portal/edi', '/portal/edi/certify', { partnerId: 'BIGAUTO01', confirmedBy: 'Dana at Big Auto EDI desk' });
    assert.match((await b.get('/portal/edi')).text, /Certified[\s\S]*confirmed by Dana/);
    assert.deepEqual((await (await fetch(`${a.url}/api/connections/status`)).json()).ediPartners, { total: 1, certified: 1 });
    await b.act('/portal/edi', '/portal/edi/save', { name: 'Bad', partnerId: '!', qualifier: 'ZZ', transport: 'AS2' });
    assert.match((await b.get('/portal/edi')).text, /Partner ID \(ISA ID\) is 2 to 15/);
  } finally {
    await a.done();
  }
});

test('T-portal-5 portal: CSV import: preview, mapping, dry run changes nothing, apply while the app keeps serving', async () => {
  assert.deepEqual(parseCsv('a,b\n"x, y","say ""hi"""\n\n1,2\n'), { header: ['a', 'b'], rows: [['x, y', 'say "hi"'], ['1', '2']], truncated: false });
  assert.deepEqual(parseCsv('Part Number;Description\nP1;Thing\n').header, ['Part Number', 'Description']);
  assert.deepEqual(guessMapping('items', ['Part Number', 'Description', 'Unit Price']), { sku: 0, name: 1, type: -1, uom: -1, cost: -1, price: 2, reorderPoint: -1, leadDays: -1 });

  const a = await app({ importBatch: 10 });
  try {
    const b = browser(a.url);
    await b.signIn();
    const N = 300;
    const lines = ['Part Number,Description,Unit Price'];
    for (let i = 0; i < N; i++) lines.push(`IMP-${String(i).padStart(4, '0')},Imported part ${i},${(i % 50) + 0.5}`);
    lines.push('IMP-BAD,,1'); // no name: a problem row
    const t = b.csrf((await b.get('/portal/import')).text);
    const up = await b.upload('/portal/import/upload', { _csrf: t, target: 'items' }, { name: 'old-parts.csv', type: 'text/csv', data: lines.join('\r\n') });
    assert.equal(up.status, 303);
    const jobUrl = up.location;
    assert.match(jobUrl, /^\/portal\/import\/job\/[\w-]+$/);
    const jobPage = (await b.get(jobUrl)).text;
    assert.match(jobPage, /First 10 of 301 rows/);
    assert.match(jobPage, /<option value="0" selected>Part Number<\/option>/);

    const itemsBefore = (await (await fetch(`${a.url}/api/items?limit=200`)).json()).items.length;
    const map = { map_sku: '0', map_name: '1', map_price: '2' };
    await b.post(`${jobUrl}/dry-run`, { _csrf: t, ...map });
    const dry = (await b.get(jobUrl)).text;
    assert.match(dry, /300 rows can import\. 1 rows have problems/);
    assert.match(dry, /<td>302<\/td><td>Name is empty\.<\/td>/);
    assert.equal((await (await fetch(`${a.url}/api/items?limit=200`)).json()).items.length, itemsBefore, 'the dry run changed nothing');

    // Apply without the dry run's columns: refused. Then apply for real while GETs keep coming.
    assert.equal((await b.post(`${jobUrl}/apply`, { _csrf: t })).status, 303);
    assert.match((await b.get(jobUrl)).text, /Tick the box to confirm/);
    let served = 0;
    let servedDuring = 0;
    let finished = false;
    const applying = b.post(`${jobUrl}/apply`, { _csrf: t, confirm: 'yes' }).then((r) => ((finished = true), r));
    while (!finished) {
      const r = await fetch(`${a.url}/api/health`);
      assert.equal(r.status, 200);
      served++;
      if (!finished) servedDuring++;
      await r.text();
      // Pace the checks. A tight loop opens thousands of sockets in a few seconds,
      // and Windows on Node 18 starts refusing them ("fetch failed").
      await new Promise((done) => setTimeout(done, 15));
    }
    assert.equal((await applying).status, 303);
    assert.ok(servedDuring >= 1, `the app answered ${served} request(s) while the import ran`);
    assert.match((await b.get(jobUrl)).text, /Imported 300 rows, skipped 1/);
    const all = (await (await fetch(`${a.url}/api/items?query=IMP-&limit=200`)).json()).items;
    assert.equal(all.length, 200, 'list is capped at 200; the rest are there too');
    assert.equal((await (await fetch(`${a.url}/api/items/IMP-0299`)).json()).name, 'Imported part 299');
    const entries = (await (await fetch(`${a.url}/api/audit?actor=owner-portal&limit=500`)).json());
    assert.equal((entries.entries || entries).length, 300, 'one ERP audit entry per imported row');
    assert.equal((await b.post(`${jobUrl}/apply`, { _csrf: t, confirm: 'yes' })).status, 409, 'never twice');

    // Stock counts import, then a screenshot for Claude.
    const t2 = b.csrf((await b.get('/portal/import')).text);
    const st = await b.upload('/portal/import/upload', { _csrf: t2, target: 'stock' }, { name: 'counts.csv', type: 'text/csv', data: 'SKU,Location,Qty on hand\nIMP-0001,BIN-A,12\n' });
    await b.post(`${st.location}/dry-run`, { _csrf: t2, map_sku: '0', map_location: '1', map_countTo: '2' });
    await b.post(`${st.location}/apply`, { _csrf: t2, confirm: 'yes' });
    const stock = await (await fetch(`${a.url}/api/stock?sku=IMP-0001`)).json();
    assert.equal(stock.onHand, 12);
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    const ss = await b.upload('/portal/import/upload', { _csrf: t2, target: 'items', note: 'old parts screen' }, { name: 'screen.png', type: 'image/png', data: png });
    assert.equal(ss.location, '/portal/import');
    assert.match((await b.get('/portal/import')).text, /screen\.png[\s\S]*queued for Claude/);
    assert.equal(fs.readdirSync(path.join(a.dir, 'imports', 'screenshots')).length, 1);
    const actions = a.portal.read().audit.map((x) => x.action);
    for (const want of ['import.upload', 'import.dry-run', 'import.apply', 'import.screenshot']) assert.ok(actions.includes(want), want);
  } finally {
    await a.done();
  }
});

test('T-portal-7 portal: looks like the dashboard, is keyboard and screen-reader friendly, and has a phone menu', async () => {
  const a = await app();
  try {
    const b = browser(a.url);
    await b.signIn();
    for (const p of ['/portal', '/portal/connections', '/portal/devices', '/portal/network', '/portal/edi', '/portal/import', '/portal/activity']) {
      const { status, text } = await b.get(p);
      assert.equal(status, 200, p);
      assert.match(text, /<html lang="en">/);
      assert.match(text, /<a class="skip" href="#main">Skip to content<\/a>/);
      assert.match(text, /<button class="menu" id="menu-btn" type="button" aria-expanded="false" aria-controls="portal-nav">/, `${p}: hamburger menu`);
      assert.match(text, /@media \(max-width:860px\)\{[^}]*\.menu\{display:inline-flex\}/, `${p}: the menu shows on phones`);
      assert.match(text, /html\.js nav\.side\{display:none/);
      assert.match(text, /aria-current="page"/);
      assert.match(text, /:focus-visible\{outline:3px solid var\(--focus\)/);
      // Every visible field has a label.
      for (const [, id] of text.matchAll(/<(?:input|select|textarea)(?![^>]*type="hidden")[^>]*\bid="([^"]+)"/g)) assert.match(text, new RegExp(`<label[^>]*for="${id}"`), `${p}: label for #${id}`);
      for (const [tag] of text.matchAll(/<input(?![^>]*type="hidden")(?![^>]*\bid=)[^>]*>/g)) assert.fail(`${p}: an input without an id/label: ${tag}`);
      assert.doesNotMatch(text, /style="/, 'no inline styles (the CSP allows only the nonce\'d sheet)');
    }
    // One product with the dashboard: the shared tokens match.
    const dash = path.join(HERE, '..', '..', 'harness', 'dashboard', 'app.css');
    if (fs.existsSync(dash)) {
      const css = fs.readFileSync(dash, 'utf8');
      for (const k of ['bg', 'surface', 'ink', 'muted', 'accent', 'ok', 'warn', 'bad']) assert.ok(css.includes(`--${k}: ${TOKENS.light[k]};`), `light --${k}`);
      for (const k of ['bg', 'ink', 'accent']) assert.ok(css.includes(`--${k}: ${TOKENS.dark[k]};`), `dark --${k}`);
    }
    // Activity is read only.
    assert.equal((await b.act('/portal/activity', '/portal/activity', {})).status, 404);
  } finally {
    await a.done();
  }
});

test('portal: npm run owner-password sets the password from a terminal (or a pipe) and never prints it', async () => {
  const { spawnSync } = await import('node:child_process');
  const dir = tmp();
  try {
    const run = (input) => spawnSync(process.execPath, [path.join(HERE, 'app', 'owner-password.mjs')], { input, env: { ...process.env, ERP_DATA: path.join(dir, 'erp.json') }, encoding: 'utf8', windowsHide: true });
    const short = run('short\n');
    assert.equal(short.status, 1);
    assert.match(short.stderr, /at least 12 characters\. Nothing changed/);
    const ok = run(`${PW}\n`);
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /Owner password saved/);
    assert.ok(!(ok.stdout + ok.stderr).includes(PW));
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'portal.json'), 'utf8'));
    assert.equal(await verifyPassword(PW, saved.owner.hash), true);
    assert.ok(!JSON.stringify(saved).includes(PW));
  } finally {
    rm(dir);
  }
});
