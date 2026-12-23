#!/usr/bin/env node
// The ERP's HTTP server: a REST API under /api, the dashboard at /, and the owner portal at /portal.
// No dependencies.
//
//   node app/server.mjs                 # http://127.0.0.1:3000, data in data/erp.json
//   PORT=0 node app/server.mjs          # any free port; the ready line says which
//
// Settings (environment): PORT, HOST (default 127.0.0.1), ERP_CONFIG (default erp.config.json),
// ERP_DATA (default data/erp.json), ERP_SEED=none (start empty), ERP_API_TOKEN (require
// "Authorization: Bearer <token>" on /api), ERP_EXIT_ON_STDIN_END=1 (stop when the parent closes stdin),
// ERP_PORTAL_KEY (key for the portal's saved API keys; else data/portal.key is made), ERP_SECURE_COOKIES=1
// (behind an https proxy), ERP_CARRIER_LIVE=1 (let a hooked-up carrier be called for real; off by default).
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { loadConfig, ConfigError } from './config.mjs';
import { openStore } from './store.mjs';
import { createErp, emptyDb, ErpError } from './erp.mjs';
import { buildSeed } from './seed.mjs';
import { dashboardHtml } from './dashboard.mjs';
import { createPortal } from './portal.mjs';
import { carrierStatus } from './carriers.mjs';

const APP_DIR = path.dirname(fileURLToPath(import.meta.url));
const MAX_BODY = 1024 * 1024;

// [method, path, operation]. Writes are every method but GET. The MCP ops server's http adapter
// calls the routes marked "mcp" (see ops/mcp/README.md); keep those paths as they are.
export const ROUTES = [
  ['GET', '/dashboard', 'dashboard'],
  ['GET', '/items', 'listItems'], // mcp list_items
  ['POST', '/items', 'createItem'],
  ['GET', '/items/:sku', 'getItem'],
  ['PATCH', '/items/:sku', 'updateItem'],
  ['GET', '/units/convert', 'convertUnits'],
  ['GET', '/boms', 'listBoms'],
  ['POST', '/boms', 'saveBom'],
  ['POST', '/boms/:sku/:rev/activate', 'activateBom'],
  ['GET', '/routings/:sku', 'getRouting'],
  ['PUT', '/routings/:sku', 'setRouting'],
  ['GET', '/locations', 'listLocations'],
  ['GET', '/stock', 'getStock'], // mcp get_stock
  ['GET', '/stock/moves', 'listMoves'],
  ['POST', '/stock/transfers', 'transferStock'],
  ['POST', '/stock/adjustments', 'adjustStock'],
  ['GET', '/trace/lots/:lot', 'traceLot'],
  ['GET', '/suppliers', 'listSuppliers'],
  ['POST', '/suppliers', 'createSupplier'],
  ['GET', '/purchase-orders', 'listPurchaseOrders'],
  ['POST', '/purchase-orders', 'createPurchaseOrder'],
  ['GET', '/purchase-orders/:po', 'getPurchaseOrder'],
  ['POST', '/purchase-orders/:po/send', 'sendPurchaseOrder'],
  ['POST', '/purchase-orders/:po/cancel', 'cancelPurchaseOrder'],
  ['POST', '/purchase-orders/:po/close', 'closePurchaseOrder'],
  ['POST', '/purchase-orders/:po/receipts', 'receivePo'], // mcp receive_po
  ['GET', '/work-orders', 'listWorkOrders'],
  ['POST', '/work-orders', 'createWorkOrder'], // mcp create_work_order
  ['GET', '/work-orders/:wo', 'getWorkOrder'],
  ['POST', '/work-orders/:wo/moves', 'moveWorkOrder'], // mcp move_work_order
  ['GET', '/customers', 'listCustomers'],
  ['POST', '/customers', 'createCustomer'],
  ['GET', '/sales-orders', 'listSalesOrders'],
  ['POST', '/sales-orders', 'createSalesOrder'], // mcp create_sales_order
  ['GET', '/sales-orders/:so', 'getSalesOrder'],
  ['GET', '/sales-orders/:so/pick-list', 'pickList'],
  ['POST', '/sales-orders/:so/cancel', 'cancelSalesOrder'],
  ['POST', '/sales-orders/:so/shipments', 'shipOrder'], // mcp ship_order
  ['GET', '/shipments', 'listShipments'],
  ['GET', '/shipments/:shipment', 'getShipment'],
  ['POST', '/labels/print', 'printLabels'], // mcp print_labels
  ['GET', '/labels/jobs', 'listLabelJobs'],
  ['GET', '/labels/jobs/:job/output', 'labelOutput'],
  ['GET', '/invoices', 'listInvoices'],
  ['POST', '/invoices', 'createInvoice'],
  ['GET', '/invoices/:invoice', 'getInvoice'],
  ['PATCH', '/invoices/:invoice', 'updateInvoice'],
  ['POST', '/invoices/:invoice/post', 'postInvoice'],
  ['POST', '/invoices/:invoice/void', 'voidInvoice'],
  ['POST', '/invoices/:invoice/payments', 'recordPayment'],
  ['GET', '/reports/late', 'late'], // mcp whats_late
  ['GET', '/audit', 'searchAudit'], // mcp search_audit
  ['GET', '/connections/status', 'connectionStatus'] // mcp connection_status: yes/no per hookup, from the owner portal
].map(([method, pattern, op]) => {
  const keys = [];
  const re = new RegExp(`^${pattern.replace(/:(\w+)/g, (_, k) => (keys.push(k), '([^/]+)'))}$`);
  return { method, pattern, op, keys, re };
});

const send = (res, status, body, headers = {}) => {
  const isBuf = body instanceof Uint8Array;
  const data = isBuf || typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': isBuf || typeof body === 'string' ? headers['Content-Type'] || 'text/plain; charset=utf-8' : 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers });
  res.end(data);
};
const decode = (v) => {
  if (typeof v !== 'string' || !v) return '';
  try {
    return decodeURIComponent(v);
  } catch {
    return v;
  }
};

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new ErpError(413, 'The request body is too big (1 MB at most).'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text.trim()) return resolve({});
      try {
        const v = JSON.parse(text);
        if (!v || typeof v !== 'object' || Array.isArray(v)) return reject(new ErpError(400, 'The body must be one JSON object.'));
        resolve(v);
      } catch {
        reject(new ErpError(400, 'The body is not valid JSON.'));
      }
    });
    req.on('error', reject);
  });
}

/**
 * The request handler. token: when set, every /api call needs "Authorization: Bearer <token>".
 * portal: the owner portal (optional). carriers: name -> { live, adapter } for live carrier calls.
 */
export function createApp({ erp, token = null, log = () => {}, portal = null, carriers = null }) {
  const cfg = erp.config;
  const want = token ? crypto.createHash('sha256').update(token).digest() : null;
  const tokenOk = (req) => {
    const m = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '');
    return !!m && crypto.timingSafeEqual(crypto.createHash('sha256').update(m[1].trim()).digest(), want);
  };

  // Live carrier call, after the shipment is saved. Off unless the carrier is hooked up AND ERP_CARRIER_LIVE=1.
  function buyCarrierLabel(shipment) {
    const c = shipment && shipment.carrier ? carriers(shipment.carrier) : null;
    if (!c || !c.live || !c.adapter || shipment.tracking) return;
    c.adapter
      .buyLabel(shipment)
      .then((r) => erp.write('setShipmentTracking', { shipment: shipment.shipment, tracking: r.tracking }, { actor: `carrier:${c.adapter.name}`, role: 'owner', reason: 'carrier answered' }))
      .catch((err) => {
        log(`carrier ${shipment.carrier}: ${err && err.message ? err.message : 'failed'}`);
        try {
          erp.write('setShipmentTracking', { shipment: shipment.shipment, error: err && err.message ? err.message : 'failed' }, { actor: `carrier:${shipment.carrier}`, role: 'owner', reason: 'carrier call failed' });
        } catch {
          // the shipment stays as saved
        }
      });
  }

  return async function handle(req, res) {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) return send(res, 200, dashboardHtml(cfg.plant.name), { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'" });
      if (url.pathname === '/favicon.ico') return send(res, 204, '');
      if (url.pathname === '/portal' || url.pathname.startsWith('/portal/')) {
        if (portal) return await portal.handle(req, res, url);
        return send(res, 404, { error: 'The owner portal is not on in this app.' });
      }
      if (!url.pathname.startsWith('/api/') && url.pathname !== '/api') return send(res, 404, { error: 'Not found.' });
      const route = url.pathname.replace(/^\/api/, '').replace(/\/+$/, '') || '/';
      if (route === '/health') return send(res, 200, { ok: true, plant: cfg.plant.name, problems: erp.verify() });
      if (want && !tokenOk(req)) return send(res, 401, { error: 'This ERP needs "Authorization: Bearer <token>".' }, { 'WWW-Authenticate': 'Bearer' });
      // The audit log is append-only: nothing edits or deletes it, not even the owner.
      if (/^\/audit(\/|$)/.test(route) && req.method !== 'GET') return send(res, 405, { error: 'The audit log can only be read. Corrections are new entries.' }, { Allow: 'GET' });

      let match = null;
      let params = {};
      for (const r of ROUTES) {
        const m = r.re.exec(route);
        if (!m) continue;
        if (r.method !== req.method) {
          match = match || 'method';
          continue;
        }
        match = r;
        params = Object.fromEntries(r.keys.map((k, i) => [k, decode(m[i + 1])]));
        break;
      }
      if (!match) return send(res, 404, { error: `No route ${req.method} /api${route}.` });
      if (match === 'method') return send(res, 405, { error: `${req.method} is not allowed on /api${route}.` });

      // Who is calling. The ops agent over MCP is always the ops-agent role; it can't claim another.
      const actor = (decode(req.headers['x-audit-actor']) || 'local-user').trim().slice(0, 80);
      const claimed = decode(req.headers['x-role']).trim();
      if (claimed && !actor.startsWith('mcp:') && !cfg.roles[claimed]) return send(res, 403, { error: `Unknown role ${claimed}.` });
      const role = actor.startsWith('mcp:') ? 'ops-agent' : claimed || 'owner';
      const ctx = { actor, role, endpoint: `${match.method} /api${match.pattern}`, requestId: req.headers['idempotency-key'] ? String(req.headers['idempotency-key']) : null };

      // Which hookups the owner has made: yes/no only, never keys, addresses or portal settings.
      if (match.op === 'connectionStatus') return send(res, 200, portal ? portal.connectionStatus() : { note: 'This app has no owner portal.' });
      if (match.method === 'GET') {
        const out = erp.read(match.op, { ...Object.fromEntries(url.searchParams), ...params }, ctx);
        if (out && out.contentType) return send(res, 200, out.body, { 'Content-Type': out.contentType });
        return send(res, 200, out);
      }
      const body = await readBody(req);
      ctx.reason = body.reason !== undefined ? String(body.reason) : decode(req.headers['x-audit-reason']);
      delete body.reason;
      const result = erp.write(match.op, { ...body, ...params }, ctx);
      if (match.op === 'shipOrder' && carriers && !ctx.replayed) buyCarrierLabel(result);
      return send(res, 200, result, ctx.replayed ? { 'Idempotent-Replayed': 'true' } : {});
    } catch (err) {
      if (err instanceof ErpError) return send(res, err.status, { error: err.message });
      log(`internal error: ${err && err.message ? err.message : String(err)}`);
      return send(res, 500, { error: 'Internal error. The change was not saved.' });
    }
  };
}

/** Start the app. Returns { url, erp, store, close }. port 0 picks a free port. */
export async function startServer({ config, configFile, dataFile = null, port = 3000, host = '127.0.0.1', token = null, seed = true, now, log = () => {}, portal: portalOpts = {}, env = process.env } = {}) {
  const cfg = config || loadConfig(configFile);
  const store = openStore({ file: dataFile, seed: () => (seed ? buildSeed(cfg, { now }) : emptyDb()) });
  let portal = null;
  const carriers = (name) => carrierStatus(portal, name, { env, shipper: { name: cfg.plant.name } });
  const erp = createErp({ config: cfg, store, now, secrets: token ? [token] : [], carriers: (name) => {
    const c = carriers(name);
    return { configured: c.configured, live: c.live };
  } });
  if (portalOpts !== false) portal = createPortal({ dataDir: dataFile ? path.dirname(dataFile) : null, erp, store, now, log, env: { ...env, ERP_API_TOKEN: token || '' }, ...portalOpts });
  const server = http.createServer(createApp({ erp, token, log, portal, carriers }));
  server.keepAliveTimeout = 2000;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  const url = `http://${host.includes(':') ? `[${host}]` : host}:${server.address().port}`;
  if (portal) portal.setAddress({ url, host, port: server.address().port, token: !!token });
  const close = () =>
    new Promise((resolve) => {
      server.close(() => resolve());
      if (server.closeAllConnections) server.closeAllConnections();
    });
  return { url, erp, store, server, portal, close };
}

function isMain() {
  try {
    return !!process.argv[1] && fs.realpathSync(path.resolve(process.argv[1])) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  const env = process.env;
  const log = (m) => process.stderr.write(`[erp] ${m}\n`);
  let app;
  try {
    app = await startServer({
      configFile: env.ERP_CONFIG || path.join(APP_DIR, '..', 'erp.config.json'),
      dataFile: env.ERP_DATA || path.join(APP_DIR, '..', 'data', 'erp.json'),
      port: env.PORT === undefined || env.PORT === '' ? 3000 : Number(env.PORT),
      host: env.HOST || '127.0.0.1',
      token: env.ERP_API_TOKEN || null,
      seed: env.ERP_SEED !== 'none',
      log
    });
  } catch (err) {
    log(err instanceof ConfigError ? err.message : err.code === 'EADDRINUSE' ? `Port ${env.PORT || 3000} is in use. Set PORT to another number.` : `Could not start: ${err.message}`);
    process.exit(1);
  }
  console.log(`ERP ready at ${app.url}  (dashboard ${app.url}/  API ${app.url}/api  owner portal ${app.url}/portal)`);
  if (app.portal && !app.portal.hasOwner()) console.log('Owner portal: set the owner password first with: npm run owner-password');
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    app.close().then(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  if (env.ERP_EXIT_ON_STDIN_END === '1') {
    process.stdin.on('end', stop);
    process.stdin.on('close', stop);
    process.stdin.resume();
  }
}
