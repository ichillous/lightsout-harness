// Adapters connect the MCP tools to the app. One method per tool:
//   reads:  listItems(input), getStock(input), whatsLate(input), searchAudit(input), connectionStatus()
//   writes: receivePo(input, ctx), createWorkOrder(input, ctx), moveWorkOrder(input, ctx),
//           createSalesOrder(input, ctx), shipOrder(input, ctx), printLabels(input, ctx)
// ctx = { tool, reason, actor, requestId }. A write must save its audit entry (with ctx.reason)
// in the same transaction as the change. Throw OpsError for anything the caller should see.
import crypto from 'node:crypto';

export class OpsError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'OpsError';
    this.status = status;
  }
}

// ---------------------------------------------------------------- HTTP (the built app's REST API)

/** Calls the app's REST API. The token is only ever sent in the Authorization header. */
export function createHttpAdapter({ baseUrl = 'http://localhost:3000/api', token, fetchImpl = globalThis.fetch, timeoutMs = 15000 } = {}) {
  const base = new URL(baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`);
  const where = `${base.protocol}//${base.host}${base.pathname}`; // never includes user:password@
  base.username = '';
  base.password = '';

  async function request(method, route, { query, body, ctx } = {}) {
    const url = new URL(route.replace(/^\//, ''), base);
    for (const [k, v] of Object.entries(query || {})) if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    const headers = { Accept: 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body) headers['Content-Type'] = 'application/json';
    if (ctx) {
      headers['X-Audit-Reason'] = encodeURIComponent(ctx.reason);
      headers['X-Audit-Actor'] = encodeURIComponent(ctx.actor);
      headers['Idempotency-Key'] = ctx.requestId;
    }
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    let res;
    try {
      res = await fetchImpl(url, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: ac.signal });
    } catch (err) {
      throw new OpsError(err && err.name === 'AbortError' ? `The app at ${where} did not answer within ${Math.round(timeoutMs / 1000)} s.` : `Could not reach the app at ${where}. Is it running?`);
    } finally {
      clearTimeout(timer);
    }
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (!res.ok) {
      const msg = (data && (data.error || data.message)) || res.statusText || 'request failed';
      throw new OpsError(`The app said ${res.status}: ${String(typeof msg === 'string' ? msg : JSON.stringify(msg)).slice(0, 300)}`, res.status);
    }
    return data;
  }

  const seg = encodeURIComponent;
  const withReason = (input, ctx) => ({ ...input, reason: ctx.reason });
  return {
    name: 'http',
    listItems: (i) => request('GET', '/items', { query: i }),
    getStock: (i) => request('GET', '/stock', { query: i }),
    whatsLate: (i) => request('GET', '/reports/late', { query: i }),
    searchAudit: (i) => request('GET', '/audit', { query: i }),
    connectionStatus: () => request('GET', '/connections/status'),
    receivePo: ({ po, ...rest }, ctx) => request('POST', `/purchase-orders/${seg(po)}/receipts`, { body: withReason(rest, ctx), ctx }),
    createWorkOrder: (i, ctx) => request('POST', '/work-orders', { body: withReason(i, ctx), ctx }),
    moveWorkOrder: ({ wo, ...rest }, ctx) => request('POST', `/work-orders/${seg(wo)}/moves`, { body: withReason(rest, ctx), ctx }),
    createSalesOrder: (i, ctx) => request('POST', '/sales-orders', { body: withReason(i, ctx), ctx }),
    shipOrder: ({ so, ...rest }, ctx) => request('POST', `/sales-orders/${seg(so)}/shipments`, { body: withReason(rest, ctx), ctx }),
    printLabels: (i, ctx) => request('POST', '/labels/print', { body: withReason(i, ctx), ctx })
  };
}

// ---------------------------------------------------------------- in-memory (tests and demos)

/** A small machine shop to play with. */
export function demoSeed() {
  return {
    settings: { allowNegative: false, overReceiptTolerancePct: 5, receiveLocation: 'RECV', finishedLocation: 'FG-01' },
    locations: ['RECV', 'RM-A1', 'WIP', 'FG-01', 'SHIP', 'QA-HOLD'],
    items: [
      { sku: 'AL6061-BAR', name: 'Aluminum 6061 bar, 1 in x 12 ft', type: 'raw', uom: 'ea', tracking: 'lot' },
      { sku: 'SS304-SHEET', name: 'Stainless 304 sheet, 4 x 8 ft', type: 'raw', uom: 'ea', tracking: 'lot' },
      { sku: 'SCREW-M5', name: 'Screw M5 x 12, zinc', type: 'part', uom: 'ea', tracking: 'none' },
      { sku: 'BRKT-100', name: 'Mounting bracket, machined', type: 'finished', uom: 'ea', tracking: 'none' },
      { sku: 'PUMP-200', name: 'Pump housing assembly', type: 'finished', uom: 'ea', tracking: 'serial' }
    ],
    boms: {
      'BRKT-100': [{ sku: 'AL6061-BAR', qty: 0.25 }, { sku: 'SCREW-M5', qty: 4 }],
      'PUMP-200': [{ sku: 'SS304-SHEET', qty: 1 }, { sku: 'SCREW-M5', qty: 8 }]
    },
    stock: [
      { sku: 'AL6061-BAR', location: 'RM-A1', lot: 'L2401', qty: 20 },
      { sku: 'SS304-SHEET', location: 'RM-A1', lot: 'L2402', qty: 10 },
      { sku: 'SCREW-M5', location: 'RM-A1', lot: null, qty: 500 },
      { sku: 'BRKT-100', location: 'FG-01', lot: null, qty: 40 }
    ],
    purchaseOrders: [
      { po: 'PO-1001', supplier: 'Metals Supply Co', expected: '2026-12-01', status: 'open', lines: [{ line: 1, sku: 'AL6061-BAR', ordered: 50, received: 0 }, { line: 2, sku: 'SCREW-M5', ordered: 1000, received: 0 }] },
      { po: 'PO-1002', supplier: 'Fastener Depot', expected: '2027-02-01', status: 'open', lines: [{ line: 1, sku: 'SCREW-M5', ordered: 2000, received: 0 }] }
    ],
    workOrders: [{ wo: 'WO-3001', sku: 'BRKT-100', qty: 100, due: '2026-12-10', status: 'released', step: 1, qtyGood: 0, qtyScrap: 0 }],
    salesOrders: [
      { so: 'SO-5001', customer: 'ACME Pumps', due: '2026-12-05', status: 'open', lines: [{ line: 1, sku: 'BRKT-100', qty: 30, shipped: 0, price: 12.5 }] },
      { so: 'SO-5002', customer: 'River Valley Farms', due: '2027-01-15', status: 'open', lines: [{ line: 1, sku: 'BRKT-100', qty: 20, shipped: 0, price: 12.5 }] }
    ],
    shipments: [],
    labelJobs: [],
    audit: []
  };
}

const WO_MOVES = { planned: ['released', 'cancelled'], released: ['in_progress', 'planned', 'cancelled'], in_progress: ['in_progress', 'done', 'released'], done: [], cancelled: [] };
const round = (n) => Math.round(n * 1e6) / 1e6;
const today = () => new Date().toISOString().slice(0, 10);
const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);

/** Keeps everything in memory. Each write runs as one transaction: all of it, with its audit entry, or none. */
export function createMemoryAdapter(seed = demoSeed(), { now = () => new Date().toISOString() } = {}) {
  let db = structuredClone(seed);
  for (const k of ['locations', 'items', 'stock', 'purchaseOrders', 'workOrders', 'salesOrders', 'shipments', 'labelJobs', 'audit']) db[k] = db[k] || [];
  db.boms = db.boms || {};
  db.settings = { allowNegative: false, overReceiptTolerancePct: 0, receiveLocation: 'RECV', finishedLocation: 'FG', ...(db.settings || {}) };
  const seq = { receipt: 0, wo: 3000 + db.workOrders.length, so: 5000 + db.salesOrders.length, shipment: db.shipments.length, job: db.labelJobs.length, audit: db.audit.length };

  const item = (sku) => {
    const it = db.items.find((x) => x.sku === sku);
    if (!it) throw new OpsError(`No item with SKU ${sku}.`);
    return it;
  };
  const location = (loc) => {
    if (!db.locations.includes(loc)) throw new OpsError(`No location named ${loc}.`);
    return loc;
  };
  const onHand = (sku, loc) => round(db.stock.filter((s) => s.sku === sku && (!loc || s.location === loc)).reduce((a, s) => a + s.qty, 0));
  const addStock = (sku, loc, lot, qty, serial) => {
    const row = serial ? null : db.stock.find((s) => s.sku === sku && s.location === loc && (s.lot || null) === (lot || null) && !s.serial);
    if (row) row.qty = round(row.qty + qty);
    else db.stock.push({ sku, location: loc, lot: lot || null, ...(serial ? { serial } : {}), qty });
  };
  /** Take qty out of stock, from the given location/lot or anywhere. Never below zero unless allowed. */
  const takeStock = (sku, qty, { loc, lot } = {}) => {
    let left = qty;
    for (const row of db.stock.filter((s) => s.sku === sku && (!loc || s.location === loc) && (!lot || s.lot === lot) && s.qty > 0)) {
      const take = Math.min(row.qty, left);
      row.qty = round(row.qty - take);
      left = round(left - take);
      if (left <= 0) break;
    }
    if (left > 0) {
      if (!db.settings.allowNegative) throw new OpsError(`Not enough ${sku}${loc ? ` in ${loc}` : ''}${lot ? ` lot ${lot}` : ''}: short ${left}.`);
      addStock(sku, loc || db.settings.finishedLocation, lot, -left);
    }
    db.stock = db.stock.filter((s) => s.qty !== 0);
  };
  const tx = (ctx, entity, entityId, fn) => {
    const before = structuredClone(db);
    try {
      const result = fn();
      db.audit.push({ id: `A-${++seq.audit}`, at: now(), actor: ctx.actor, tool: ctx.tool, reason: ctx.reason, entity, entityId, requestId: ctx.requestId, summary: result.summary });
      return result;
    } catch (err) {
      db = before;
      throw err;
    }
  };

  return {
    name: 'memory',
    snapshot: () => structuredClone(db),

    listItems({ query, limit = 50 } = {}) {
      const q = String(query || '').toLowerCase();
      const items = db.items.filter((i) => !q || i.sku.toLowerCase().includes(q) || i.name.toLowerCase().includes(q)).slice(0, limit);
      return { items: items.map((i) => ({ ...i, onHand: onHand(i.sku) })) };
    },

    getStock({ sku, location: loc }) {
      item(sku);
      const rows = db.stock.filter((s) => s.sku === sku && (!loc || s.location === loc)).map((s) => ({ ...s }));
      return { sku, onHand: onHand(sku, loc), rows };
    },

    receivePo({ po, lines }, ctx) {
      return tx(ctx, 'purchase_order', po, () => {
        const order = db.purchaseOrders.find((p) => p.po === po);
        if (!order) throw new OpsError(`No purchase order ${po}.`);
        if (!['open', 'partial'].includes(order.status)) throw new OpsError(`${po} is ${order.status}; only open orders can be received.`);
        const tol = db.settings.overReceiptTolerancePct / 100;
        const received = [];
        for (const l of lines) {
          const it = item(l.sku);
          const poLine = order.lines.find((x) => x.sku === l.sku);
          if (!poLine) throw new OpsError(`${po} has no line for ${l.sku}.`);
          const max = round(poLine.ordered * (1 + tol));
          if (round(poLine.received + l.qty) > max) throw new OpsError(`${l.sku}: receiving ${l.qty} would make ${round(poLine.received + l.qty)} of ${poLine.ordered} ordered (most allowed ${max}).`);
          const loc = location(l.location || db.settings.receiveLocation);
          if (it.tracking === 'lot' && !l.lot) throw new OpsError(`${l.sku} is lot-tracked: give a lot.`);
          if (it.tracking === 'serial') {
            if (!Number.isInteger(l.qty) || !l.serials || l.serials.length !== l.qty || new Set(l.serials).size !== l.qty) throw new OpsError(`${l.sku} is serial-tracked: give exactly ${l.qty} different serials.`);
            for (const s of l.serials) if (db.stock.some((r) => r.sku === l.sku && r.serial === s)) throw new OpsError(`${l.sku} serial ${s} is already in stock.`);
            for (const s of l.serials) addStock(l.sku, loc, l.lot, 1, s);
          } else addStock(l.sku, loc, l.lot, l.qty);
          poLine.received = round(poLine.received + l.qty);
          received.push({ sku: l.sku, qty: l.qty, location: loc, lot: l.lot || null });
        }
        order.status = order.lines.every((x) => x.received >= x.ordered) ? 'received' : 'partial';
        return { receipt: `RCV-${++seq.receipt}`, po, status: order.status, lines: received, summary: `received ${received.map((r) => `${r.qty} ${r.sku}`).join(', ')}` };
      });
    },

    createWorkOrder({ sku, qty, due, release }, ctx) {
      return tx(ctx, 'work_order', null, () => {
        item(sku);
        const wo = { wo: `WO-${++seq.wo}`, sku, qty, due: due || null, status: release ? 'released' : 'planned', step: 1, qtyGood: 0, qtyScrap: 0 };
        db.workOrders.push(wo);
        return { ...wo, summary: `created ${wo.wo} for ${qty} ${sku} (${wo.status})` };
      });
    },

    moveWorkOrder({ wo: id, to, step, qtyGood, qtyScrap = 0, location: loc }, ctx) {
      return tx(ctx, 'work_order', id, () => {
        const wo = db.workOrders.find((w) => w.wo === id);
        if (!wo) throw new OpsError(`No work order ${id}.`);
        if (!WO_MOVES[wo.status].includes(to)) throw new OpsError(`${id} is ${wo.status}; it can move to: ${WO_MOVES[wo.status].join(', ') || 'nothing (closed)'}.`);
        const from = wo.status;
        if (step) wo.step = step;
        if (to === 'done') {
          const good = qtyGood === undefined ? wo.qty : qtyGood;
          if (good + qtyScrap <= 0) throw new OpsError('A finished work order needs a good or scrap quantity above 0.');
          for (const c of db.boms[wo.sku] || []) takeStock(c.sku, round(c.qty * (good + qtyScrap)));
          if (good > 0) addStock(wo.sku, location(loc || db.settings.finishedLocation), null, good);
          wo.qtyGood = good;
          wo.qtyScrap = qtyScrap;
        }
        wo.status = to;
        return { wo: id, from, status: to, step: wo.step, qtyGood: wo.qtyGood, qtyScrap: wo.qtyScrap, summary: `${id} ${from} -> ${to}` };
      });
    },

    createSalesOrder({ customer, due, lines }, ctx) {
      return tx(ctx, 'sales_order', null, () => {
        const so = { so: `SO-${++seq.so}`, customer, due: due || null, status: 'open', lines: lines.map((l, i) => (item(l.sku), { line: i + 1, sku: l.sku, qty: l.qty, shipped: 0, price: l.price ?? null })) };
        db.salesOrders.push(so);
        return { ...structuredClone(so), summary: `created ${so.so} for ${customer}` };
      });
    },

    shipOrder({ so: id, lines, carrier, tracking }, ctx) {
      return tx(ctx, 'sales_order', id, () => {
        const so = db.salesOrders.find((s) => s.so === id);
        if (!so) throw new OpsError(`No sales order ${id}.`);
        if (!['open', 'partial'].includes(so.status)) throw new OpsError(`${id} is ${so.status}; only open orders can ship.`);
        const want = lines || so.lines.filter((l) => l.shipped < l.qty).map((l) => ({ sku: l.sku, qty: round(l.qty - l.shipped) }));
        if (!want.length) throw new OpsError(`${id} has nothing left to ship.`);
        const shipped = [];
        for (const l of want) {
          const line = so.lines.find((x) => x.sku === l.sku && x.shipped < x.qty);
          if (!line) throw new OpsError(`${id} has no open line for ${l.sku}.`);
          if (round(line.shipped + l.qty) > line.qty) throw new OpsError(`${l.sku}: shipping ${l.qty} is more than the ${round(line.qty - line.shipped)} still open.`);
          takeStock(l.sku, l.qty, { loc: l.location, lot: l.lot });
          line.shipped = round(line.shipped + l.qty);
          shipped.push({ sku: l.sku, qty: l.qty });
        }
        so.status = so.lines.every((x) => x.shipped >= x.qty) ? 'shipped' : 'partial';
        const shipment = { shipment: `SH-${++seq.shipment}`, so: id, carrier: carrier || null, tracking: tracking || null, lines: shipped };
        db.shipments.push(shipment);
        return { ...shipment, status: so.status, summary: `shipped ${shipped.map((s) => `${s.qty} ${s.sku}`).join(', ')} on ${shipment.shipment}` };
      });
    },

    printLabels({ kind, ref, copies = 1, format = 'zpl', printer = 'default' }, ctx) {
      return tx(ctx, 'label_job', ref, () => {
        const known = {
          item: () => item(ref).name,
          lot: () => (db.stock.some((s) => s.lot === ref) ? `Lot ${ref}` : null),
          location: () => (db.locations.includes(ref) ? `Location ${ref}` : null),
          work_order: () => (db.workOrders.some((w) => w.wo === ref) ? `Work order ${ref}` : null),
          shipment: () => (db.shipments.some((s) => s.shipment === ref) ? `Shipment ${ref}` : null)
        }[kind]();
        if (!known) throw new OpsError(`No ${kind.replace('_', ' ')} ${ref} to label.`);
        const job = { job: `LBL-${++seq.job}`, kind, ref, copies, format, printer, status: 'sent' };
        if (format === 'zpl') job.zpl = zplLabel(known, ref, copies);
        db.labelJobs.push(job);
        return { ...job, summary: `${copies} ${format} label(s) for ${kind} ${ref} to ${printer}` };
      });
    },

    whatsLate({ asOf = today(), horizonDays = 0 } = {}) {
      const cutoff = addDays(asOf, horizonDays);
      const rows = [];
      for (const p of db.purchaseOrders) if (['open', 'partial'].includes(p.status) && p.expected && p.expected <= cutoff) rows.push({ type: 'purchase_order', id: p.po, due: p.expected, who: p.supplier, open: p.lines.filter((l) => l.received < l.ordered).map((l) => `${round(l.ordered - l.received)} ${l.sku}`).join(', ') });
      for (const w of db.workOrders) if (['planned', 'released', 'in_progress'].includes(w.status) && w.due && w.due <= cutoff) rows.push({ type: 'work_order', id: w.wo, due: w.due, who: w.sku, open: `${w.qty} ${w.sku} (${w.status})` });
      for (const s of db.salesOrders) if (['open', 'partial'].includes(s.status) && s.due && s.due <= cutoff) rows.push({ type: 'sales_order', id: s.so, due: s.due, who: s.customer, open: s.lines.filter((l) => l.shipped < l.qty).map((l) => `${round(l.qty - l.shipped)} ${l.sku}`).join(', ') });
      for (const r of rows) {
        r.daysLate = daysBetween(r.due, asOf);
        r.late = r.daysLate > 0;
      }
      rows.sort((a, b) => b.daysLate - a.daysLate || a.id.localeCompare(b.id));
      return { asOf, horizonDays, late: rows.filter((r) => r.late).length, rows };
    },

    searchAudit({ entity, id, tool, actor, text, since, limit = 50 } = {}) {
      const t = String(text || '').toLowerCase();
      const rows = db.audit
        .filter((a) => (!entity || a.entity === entity) && (!id || a.entityId === id || String(a.summary).includes(id)) && (!tool || a.tool === tool) && (!actor || a.actor === actor) && (!since || a.at.slice(0, 10) >= since) && (!t || `${a.reason} ${a.summary}`.toLowerCase().includes(t)))
        .slice()
        .reverse()
        .slice(0, limit);
      return { count: rows.length, entries: rows };
    },

    connectionStatus() {
      // The demo plant has no owner portal, so nothing is hooked up.
      return { carriers: { UPS: 'not hooked up', FedEx: 'not hooked up' }, email: 'not hooked up', accounting: 'not hooked up', printers: {}, ediPartners: { total: 0, certified: 0 }, note: 'Demo plant in memory: there is no owner portal, so nothing is hooked up.' };
    }
  };
}

/** A 4x6 in label at 203 dpi: a title line and a Code 128 barcode of the reference. */
export function zplLabel(title, ref, copies = 1) {
  const clean = (s) => String(s).replace(/[\^~\r\n]/g, ' ').slice(0, 60);
  return `^XA^CI28^PW812^LL1218^FO40,40^A0N,48,48^FD${clean(title)}^FS^FO40,120^BY3^BCN,160,Y,N,N^FD${clean(ref)}^FS^PQ${copies}^XZ`;
}

export const newRequestId = () => crypto.randomUUID();

/** Pick the adapter from the environment: OPS_ADAPTER=memory, or http (default) with OPS_API_URL and OPS_API_TOKEN. */
export function loadAdapter(env = process.env) {
  const kind = (env.OPS_ADAPTER || 'http').toLowerCase();
  if (kind === 'memory') return createMemoryAdapter();
  if (kind === 'http') return createHttpAdapter({ baseUrl: env.OPS_API_URL || 'http://localhost:3000/api', token: env.OPS_API_TOKEN || undefined, timeoutMs: Number(env.OPS_API_TIMEOUT_MS) || 15000 });
  throw new Error(`OPS_ADAPTER must be "http" or "memory" (got "${kind}").`);
}
