// The ERP core: every module from the erp blueprint, with its state machine and rules enforced here,
// on the server. No I/O: the store keeps the data, the HTTP layer (server.mjs) calls in.
//
//   erp.read(name, input, ctx)   reads never write
//   erp.write(name, input, ctx)  one write = one transaction: the change, its stock moves and its audit entry
//
// ctx = { actor, role, reason, requestId, endpoint }. The ops agent (role "ops-agent") must give a reason.
import { allows, matches } from './config.mjs';
import { zpl, pdf } from './labels.mjs';

export class ErpError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'ErpError';
    this.status = status;
  }
}
const bad = (m) => {
  throw new ErpError(400, m);
};
const notFound = (m) => {
  throw new ErpError(404, m);
};
const conflict = (m) => {
  throw new ErpError(409, m);
};

const r6 = (n) => Math.round(n * 1e6) / 1e6;
const toCents = (dollars) => Math.round(Number(dollars) * 100);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
const clone = (v) => (v === undefined ? undefined : structuredClone(v));
const num = (v, name) => {
  const n = typeof v === 'string' && v.trim() ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n)) bad(`${name} must be a number.`);
  return n;
};
const positive = (v, name) => {
  const n = num(v, name);
  if (!(n > 0)) bad(`${name} must be more than 0.`);
  return n;
};
const dateOr = (v, name, fallback = null) => {
  if (v === undefined || v === null || v === '') return fallback;
  if (!DATE.test(String(v)) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) bad(`${name} must be a date like 2026-12-31.`);
  return String(v);
};
const code = (v, name) => {
  const s = String(v ?? '').trim().toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9._-]{0,39}$/.test(s)) bad(`${name} must be letters, digits, dots or dashes (like AL6061-BAR).`);
  return s;
};
const text = (v, name, max = 200) => {
  const s = String(v ?? '').trim();
  if (!s) bad(`${name} is required.`);
  return s.slice(0, max);
};

export const WO_MOVES = { planned: ['released', 'cancelled'], released: ['in_progress', 'planned', 'cancelled'], in_progress: ['in_progress', 'released', 'done'], done: [], cancelled: [] };
const ITEM_TYPES = ['raw', 'part', 'finished', 'service'];
const PAY_METHODS = ['check', 'ach', 'wire', 'card', 'cash'];
const SECRET_KEY = /(token|secret|password|passwd|api.?key|authorization|card.?number|account.?number|routing.?number|cvv|cvc)/i;

export function emptyDb() {
  return {
    items: [],
    boms: [],
    routings: [],
    suppliers: [],
    customers: [],
    stock: [],
    moves: [],
    lots: {},
    purchaseOrders: [],
    receipts: [],
    workOrders: [],
    salesOrders: [],
    shipments: [],
    labelJobs: [],
    invoices: [],
    audit: [],
    idempotency: [],
    seq: { po: 1000, wo: 3000, so: 5000, shipment: 1000, receipt: 0, move: 0, job: 0, draft: 0, invoice: 0, audit: 0 }
  };
}

/**
 * carriers(name): { configured, live } for a shipping carrier, from the owner portal. Default: none hooked up.
 */
export function createErp({ config: cfg, store, now = () => new Date(), secrets = [], carriers: carrierHook = () => ({ configured: false, live: false }) }) {
  const locations = new Map(cfg.inventory.locations.map((l) => [l.code, l]));
  const firstLoc = (type) => (cfg.inventory.locations.find((l) => l.type === type) || {}).code;
  const units = new Set([...cfg.units.base, ...cfg.units.conversions.flatMap((c) => [c.from, c.to])]);
  const secretList = secrets.filter((s) => typeof s === 'string' && s.length >= 4);
  const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: cfg.plant.timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now());

  // ------------------------------------------------------------ masking (audit entries never hold secrets)
  const maskText = (s) => {
    if (s === null || s === undefined) return s;
    let out = String(s);
    for (const v of secretList) out = out.split(v).join('[redacted]');
    return out.replace(/Bearer\s+\S+/gi, 'Bearer [redacted]').replace(/\b\d{8,15}(\d{4})\b/g, '****$1');
  };
  const mask = (v) => {
    if (Array.isArray(v)) return v.map(mask);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, SECRET_KEY.test(k) ? '[masked]' : mask(x)]));
    return typeof v === 'string' ? maskText(v) : v;
  };

  // ------------------------------------------------------------ lookups
  const item = (db, sku) => db.items.find((i) => i.sku === String(sku ?? '').trim().toUpperCase()) || notFound(`No item with SKU ${sku}.`);
  const loc = (c) => locations.get(String(c ?? '').toUpperCase()) || notFound(`No location named ${c}. Locations: ${[...locations.keys()].join(', ')}.`);
  const find = (list, key, id, what) => list.find((x) => x[key] === String(id ?? '').trim().toUpperCase()) || notFound(`No ${what} ${id}.`);
  const unitOk = (u, name) => (units.has(u) ? u : bad(`${name} "${u}" is not a unit in this plant (units: ${[...units].join(', ')}).`));

  /** Convert through the config's conversions (any number of hops). Item-specific ones apply to that SKU only. */
  function convert(qty, from, to, sku) {
    if (from === to) return qty;
    const edges = cfg.units.conversions.filter((c) => !c.sku || c.sku === sku);
    const factor = new Map([[from, 1]]);
    const queue = [from];
    while (queue.length) {
      const u = queue.shift();
      for (const c of edges) {
        if (c.from === u && !factor.has(c.to)) factor.set(c.to, factor.get(u) * c.factor), queue.push(c.to);
        if (c.to === u && !factor.has(c.from)) factor.set(c.from, factor.get(u) / c.factor), queue.push(c.from);
      }
    }
    if (!factor.has(to)) bad(`No conversion from ${from} to ${to}${sku ? ` for ${sku}` : ''}.`);
    return r6(qty * factor.get(to));
  }

  // ------------------------------------------------------------ stock: changes only through moves
  const onHand = (db, sku, where) => r6(db.stock.filter((s) => s.sku === sku && (!where || s.location === where)).reduce((a, s) => a + s.qty, 0));
  const held = (db, sku) => r6(db.stock.filter((s) => s.sku === sku && loc(s.location).type === 'hold').reduce((a, s) => a + s.qty, 0));
  const rowOf = (db, m, where) => db.stock.find((s) => s.sku === m.sku && s.location === where && (s.lot || null) === (m.lot || null) && (s.serial || null) === (m.serial || null));

  /** Apply one stock move. Every rule about stock lives here. */
  function move(db, ctx, m) {
    const it = item(db, m.sku);
    if (!(m.qty > 0)) bad(`Quantity for ${m.sku} must be more than 0.`);
    if (it.tracking === 'lot' && !m.lot) bad(`${m.sku} is lot-tracked: name the lot.`);
    if (it.tracking === 'serial' && (!m.serial || m.qty !== 1)) bad(`${m.sku} is serial-tracked: move one serial at a time.`);
    if (m.lot && db.lots[m.lot] && db.lots[m.lot].sku !== m.sku) conflict(`Lot ${m.lot} belongs to ${db.lots[m.lot].sku}, not ${m.sku}.`);
    if (m.from) {
      const from = loc(m.from);
      if (from.type === 'hold' && ['issue', 'ship'].includes(m.reason)) conflict(`Nothing is used or shipped from ${from.code}: it is on hold.`);
      const row = rowOf(db, m, from.code);
      const have = row ? row.qty : 0;
      if (have < m.qty - 1e-9 && !(cfg.inventory.allowNegative && from.type !== 'hold')) {
        conflict(`Not enough ${m.sku} in ${from.code}${m.lot ? ` lot ${m.lot}` : ''}${m.serial ? ` serial ${m.serial}` : ''}: have ${have}, need ${m.qty}.`);
      }
      if (row) row.qty = r6(row.qty - m.qty);
      else db.stock.push({ sku: m.sku, location: from.code, lot: m.lot || null, serial: m.serial || null, qty: -m.qty });
    }
    if (m.to) {
      const to = loc(m.to);
      if (m.serial && db.stock.some((s) => s.sku === m.sku && s.serial === m.serial && s.qty > 0)) conflict(`${m.sku} serial ${m.serial} is already in stock.`);
      const row = rowOf(db, m, to.code);
      if (row) row.qty = r6(row.qty + m.qty);
      else db.stock.push({ sku: m.sku, location: to.code, lot: m.lot || null, serial: m.serial || null, qty: m.qty });
      if (m.lot && !db.lots[m.lot]) db.lots[m.lot] = { lot: m.lot, sku: m.sku, at: now().toISOString(), source: m.reason, ref: m.ref || null, madeFrom: m.madeFrom || [] };
    }
    db.stock = db.stock.filter((s) => Math.abs(s.qty) > 1e-9);
    db.moves.push({ id: `M-${++db.seq.move}`, at: now().toISOString(), sku: m.sku, qty: m.qty, from: m.from || null, to: m.to || null, lot: m.lot || null, serial: m.serial || null, reason: m.reason, ref: m.ref || null, actor: ctx.actor });
  }

  /** Where to take stock from: oldest lot first, never from hold. purpose "ship" uses pickable locations only. */
  function allocate(db, sku, qty, { purpose, location, lot, serial } = {}) {
    if (location && loc(location).type === 'hold') conflict(`Nothing is used or shipped from ${loc(location).code}: it is on hold.`);
    const usable = (l) => l.type !== 'hold' && (location ? true : purpose === 'ship' ? l.pickable || l.type === 'shipping' : l.type !== 'shipping');
    const age = (s) => (s.lot && db.lots[s.lot] ? db.lots[s.lot].at : '');
    const rows = db.stock
      .filter((s) => s.sku === sku && s.qty > 0 && (!location || s.location === loc(location).code) && (!lot || s.lot === lot) && (!serial || s.serial === serial) && usable(loc(s.location)))
      .sort((a, b) => age(a).localeCompare(age(b)) || String(a.lot).localeCompare(String(b.lot)) || a.location.localeCompare(b.location));
    const out = [];
    let left = qty;
    for (const s of rows) {
      if (left <= 1e-9) break;
      const take = r6(Math.min(s.qty, left));
      out.push({ sku, location: s.location, lot: s.lot, serial: s.serial, qty: take });
      left = r6(left - take);
    }
    if (left > 1e-9) {
      if (cfg.inventory.allowNegative && rows.length) out.push({ sku, location: rows[0].location, lot: rows[0].lot, serial: null, qty: left });
      else {
        const have = r6(qty - left);
        const onHold = held(db, sku);
        conflict(`Not enough ${sku}${lot ? ` lot ${lot}` : ''}${location ? ` in ${location}` : ''} to ${purpose === 'ship' ? 'ship' : 'use'}: have ${have}, need ${qty}${onHold ? ` (${onHold} more is on hold)` : ''}.`);
      }
    }
    return out;
  }

  // ------------------------------------------------------------ the operations
  const W = (o) => ({ kind: 'write', ...o });
  const R = (o) => ({ kind: 'read', ...o });

  const itemView = (db, i) => ({ ...i, onHand: onHand(db, i.sku), onHold: held(db, i.sku) });
  const poView = (p) => ({ ...p, lines: p.lines.map((l) => ({ ...l, price: l.priceCents / 100 })) });
  const soView = (s) => ({ ...s, lines: s.lines.map((l) => ({ ...l, price: l.priceCents / 100 })) });
  const activeBom = (db, sku) => db.boms.find((b) => b.sku === sku && b.status === 'active');
  const routingOf = (db, sku) => (db.routings.find((r) => r.sku === sku) || { steps: [] }).steps;

  const OPS = {
    // ---------------- items, units, BOMs, routings
    listItems: R({ perm: 'items.read', tool: 'list_items', run: (db, { query, limit = 50 }) => {
      const q = String(query || '').toLowerCase();
      const n = Math.min(200, Math.max(1, num(limit, 'limit')));
      return { items: db.items.filter((i) => !q || i.sku.toLowerCase().includes(q) || i.name.toLowerCase().includes(q)).slice(0, n).map((i) => itemView(db, i)) };
    } }),
    getItem: R({ perm: 'items.read', run: (db, { sku }) => ({ ...itemView(db, item(db, sku)), bom: activeBom(db, item(db, sku).sku) || null, routing: routingOf(db, item(db, sku).sku) }) }),
    convertUnits: R({ perm: 'items.read', run: (db, { qty, from, to, sku }) => {
      const s = sku ? item(db, sku).sku : undefined;
      return { qty: num(qty, 'qty'), from, to, sku: s || null, result: convert(num(qty, 'qty'), unitOk(from, 'from'), unitOk(to, 'to'), s) };
    } }),
    listBoms: R({ perm: 'items.read', run: (db, { sku }) => ({ boms: db.boms.filter((b) => !sku || b.sku === String(sku).toUpperCase()) }) }),
    getRouting: R({ perm: 'items.read', module: 'production', run: (db, { sku }) => ({ sku: item(db, sku).sku, steps: routingOf(db, item(db, sku).sku) }) }),

    createItem: W({ perm: 'items.write', entity: 'item', run: (db, i) => {
      const sku = code(i.sku, 'sku');
      if (db.items.some((x) => x.sku === sku)) conflict(`SKU ${sku} already exists.`);
      const type = i.type || 'part';
      if (!ITEM_TYPES.includes(type)) bad(`type must be one of: ${ITEM_TYPES.join(', ')}.`);
      const tracking = i.tracking || (matches(cfg.inventory.tracking.serial, sku) ? 'serial' : matches(cfg.inventory.tracking.lot, sku) ? 'lot' : 'none');
      if (!['none', 'lot', 'serial'].includes(tracking)) bad('tracking must be none, lot or serial.');
      if (i.gtin !== undefined && !/^\d{14}$/.test(String(i.gtin))) bad('gtin must be 14 digits.');
      const it = {
        sku,
        name: text(i.name, 'name'),
        type,
        uom: unitOk(i.uom || cfg.units.base[0], 'uom'),
        tracking,
        active: true,
        reorderPoint: i.reorderPoint === undefined ? 0 : num(i.reorderPoint, 'reorderPoint'),
        leadDays: i.leadDays === undefined ? 0 : num(i.leadDays, 'leadDays'),
        defaultLocation: i.defaultLocation ? loc(i.defaultLocation).code : null,
        costCents: i.cost === undefined ? 0 : toCents(i.cost),
        priceCents: i.price === undefined ? 0 : toCents(i.price),
        gtin: i.gtin ? String(i.gtin) : null
      };
      db.items.push(it);
      return { result: it, id: sku, action: 'create', before: null, after: it, summary: `created item ${sku} (${it.name})` };
    } }),
    updateItem: W({ perm: 'items.write', entity: 'item', run: (db, i) => {
      const it = item(db, i.sku);
      const before = clone(it);
      if (i.newSku !== undefined && String(i.newSku).toUpperCase() !== it.sku) conflict('A SKU never changes. Change the name instead.');
      if (i.tracking !== undefined && i.tracking !== it.tracking) {
        if (!['none', 'lot', 'serial'].includes(i.tracking)) bad('tracking must be none, lot or serial.');
        if (db.stock.some((s) => s.sku === it.sku)) conflict(`${it.sku} has stock, so its tracking can't change.`);
        it.tracking = i.tracking;
      }
      if (i.name !== undefined) it.name = text(i.name, 'name');
      if (i.active !== undefined) it.active = !!i.active;
      if (i.reorderPoint !== undefined) it.reorderPoint = num(i.reorderPoint, 'reorderPoint');
      if (i.leadDays !== undefined) it.leadDays = num(i.leadDays, 'leadDays');
      if (i.price !== undefined) it.priceCents = toCents(i.price);
      if (i.cost !== undefined) it.costCents = toCents(i.cost);
      return { result: it, id: it.sku, action: 'update', before, after: it, summary: `updated item ${it.sku}` };
    } }),
    saveBom: W({ perm: 'items.write', entity: 'bom', run: (db, i) => {
      const parent = item(db, i.sku);
      if (parent.type === 'raw') bad(`${parent.sku} is a raw material; it can't have a BOM.`);
      if (!Array.isArray(i.lines) || !i.lines.length) bad('A BOM needs at least one line.');
      const lines = i.lines.map((l, n) => {
        const c = item(db, l.sku);
        if (c.sku === parent.sku) bad(`BOM cycle: ${parent.sku} uses itself.`);
        const uom = unitOk(l.uom || c.uom, `lines[${n}].uom`);
        convert(1, uom, c.uom, c.sku);
        return { sku: c.sku, qty: positive(l.qty, `lines[${n}].qty`), uom, scrapPct: l.scrapPct === undefined ? 0 : num(l.scrapPct, `lines[${n}].scrapPct`) };
      });
      // No cycles of any depth: walk every other live revision from each component.
      const uses = (sku) => db.boms.filter((b) => b.sku === sku && b.status !== 'obsolete').flatMap((b) => b.lines.map((l) => l.sku));
      const walk = (sku, pathSoFar) => {
        if (sku === parent.sku) bad(`BOM cycle: ${[...pathSoFar, sku].join(' uses ')}.`);
        if (pathSoFar.includes(sku)) return;
        for (const next of uses(sku)) walk(next, [...pathSoFar, sku]);
      };
      for (const l of lines) walk(l.sku, [parent.sku]);
      const revs = db.boms.filter((b) => b.sku === parent.sku);
      const rev = i.rev ? String(i.rev).toUpperCase() : String.fromCharCode(65 + revs.length);
      const existing = revs.find((b) => b.rev === rev);
      if (existing && existing.status !== 'draft') conflict(`${parent.sku} rev ${rev} is ${existing.status}; save a new revision.`);
      const before = clone(existing) || null;
      const bom = { sku: parent.sku, rev, status: 'draft', lines };
      if (existing) Object.assign(existing, bom);
      else db.boms.push(bom);
      return { result: bom, id: `${parent.sku}@${rev}`, action: 'save', before, after: bom, summary: `saved BOM ${parent.sku} rev ${rev} (draft)` };
    } }),
    activateBom: W({ perm: 'items.write', entity: 'bom', run: (db, i) => {
      const sku = item(db, i.sku).sku;
      const bom = db.boms.find((b) => b.sku === sku && b.rev === String(i.rev).toUpperCase()) || notFound(`No BOM ${sku} rev ${i.rev}.`);
      if (bom.status !== 'draft') conflict(`${sku} rev ${bom.rev} is ${bom.status}; only a draft can be made active.`);
      const old = activeBom(db, sku);
      if (old) old.status = 'obsolete';
      bom.status = 'active';
      return { result: { sku, active: bom.rev, obsolete: old ? old.rev : null }, id: `${sku}@${bom.rev}`, action: 'activate', before: old ? { active: old.rev } : null, after: { active: bom.rev }, summary: `BOM ${sku} rev ${bom.rev} active${old ? `, rev ${old.rev} obsolete` : ''}` };
    } }),
    setRouting: W({ perm: 'items.write', module: 'production', entity: 'routing', run: (db, i) => {
      const sku = item(db, i.sku).sku;
      if (!Array.isArray(i.steps) || !i.steps.length) bad('A routing needs at least one step.');
      const centers = cfg.production.workCenters;
      const steps = i.steps
        .map((s, n) => {
          const wc = text(s.workCenter, `steps[${n}].workCenter`, 40).toUpperCase();
          if (centers.length && !centers.includes(wc)) bad(`steps[${n}].workCenter must be one of: ${centers.join(', ')}.`);
          return { step: positive(s.step, `steps[${n}].step`), workCenter: wc, description: String(s.description || '').slice(0, 120), setupMin: s.setupMin ? num(s.setupMin, 'setupMin') : 0, runMin: s.runMin ? num(s.runMin, 'runMin') : 0, optional: !!s.optional };
        })
        .sort((a, b) => a.step - b.step);
      if (new Set(steps.map((s) => s.step)).size !== steps.length) bad('Step numbers must be different.');
      const before = clone(db.routings.find((r) => r.sku === sku)) || null;
      db.routings = db.routings.filter((r) => r.sku !== sku).concat([{ sku, steps }]);
      return { result: { sku, steps }, id: sku, action: 'set', before, after: { sku, steps }, summary: `routing for ${sku}: ${steps.map((s) => `${s.step} ${s.workCenter}`).join(', ')}` };
    } }),

    // ---------------- inventory
    listLocations: R({ perm: 'inventory.read', run: () => ({ locations: cfg.inventory.locations }) }),
    getStock: R({ perm: 'inventory.read', tool: 'get_stock', run: (db, { sku, location }) => {
      const it = item(db, sku);
      const where = location ? loc(location).code : null;
      const rows = db.stock.filter((s) => s.sku === it.sku && (!where || s.location === where)).map((s) => ({ ...s, hold: loc(s.location).type === 'hold' }));
      const total = onHand(db, it.sku, where);
      const onHold = r6(rows.filter((r) => r.hold).reduce((a, r) => a + r.qty, 0));
      return { sku: it.sku, uom: it.uom, onHand: total, available: r6(total - onHold), onHold, rows };
    } }),
    listMoves: R({ perm: 'inventory.read', run: (db, { sku, lot, limit = 100 }) => {
      const s = sku ? String(sku).toUpperCase() : null;
      const rows = db.moves.filter((m) => (!s || m.sku === s) && (!lot || m.lot === lot));
      return { count: rows.length, moves: rows.slice(-Math.min(1000, num(limit, 'limit'))).reverse() };
    } }),
    traceLot: R({ perm: 'inventory.read', run: (db, { lot }) => {
      const start = db.lots[lot] || notFound(`No lot ${lot}.`);
      // Down: every lot made from this one, and so on. Then every shipment of any of them.
      const down = [start.lot];
      for (let i = 0; i < down.length; i++) for (const l of Object.values(db.lots)) if (l.madeFrom.includes(down[i]) && !down.includes(l.lot)) down.push(l.lot);
      const shipments = db.shipments.flatMap((sh) => sh.lines.filter((l) => down.includes(l.lot)).map((l) => ({ shipment: sh.shipment, so: sh.so, customer: sh.customer, customerName: sh.customerName, at: sh.at, sku: l.sku, lot: l.lot, qty: l.qty })));
      const usedBy = db.workOrders.filter((w) => (w.consumed || []).some((c) => c.lot === start.lot)).map((w) => w.wo);
      return { lot: start.lot, sku: start.sku, source: start.source, ref: start.ref, madeFrom: start.madeFrom, usedBy, lots: down, shipments, customers: [...new Set(shipments.map((s) => s.customer))] };
    } }),
    transferStock: W({ perm: 'inventory.transfer', entity: 'stock', needsReason: (i) => /HOLD/i.test(String(i.from || '')), run: (db, i, ctx) => {
      const it = item(db, i.sku);
      const qty = positive(i.qty, 'qty');
      const from = loc(i.from).code;
      const to = loc(i.to).code;
      if (from === to) bad('from and to are the same location.');
      const before = { from: onHand(db, it.sku, from), to: onHand(db, it.sku, to) };
      move(db, ctx, { sku: it.sku, qty, from, to, lot: i.lot || null, serial: i.serial || null, reason: 'transfer', ref: i.ref || null });
      const after = { from: onHand(db, it.sku, from), to: onHand(db, it.sku, to) };
      return { result: { sku: it.sku, qty, from, to, lot: i.lot || null, serial: i.serial || null, onHand: onHand(db, it.sku) }, id: it.sku, action: 'transfer', before, after, summary: `moved ${qty} ${it.uom} ${it.sku}${i.lot ? ` lot ${i.lot}` : ''} ${from} -> ${to}` };
    } }),
    adjustStock: W({ perm: 'inventory.adjust', entity: 'stock', needsReason: () => true, run: (db, i, ctx) => {
      const it = item(db, i.sku);
      const where = loc(i.location).code;
      const m = { sku: it.sku, lot: i.lot || null, serial: i.serial || null };
      const current = (rowOf(db, m, where) || { qty: 0 }).qty;
      const delta = i.countTo !== undefined ? r6(num(i.countTo, 'countTo') - current) : num(i.qty, 'qty');
      if (!delta) bad('Nothing to adjust: the count already matches.');
      move(db, ctx, { ...m, qty: Math.abs(delta), from: delta < 0 ? where : null, to: delta > 0 ? where : null, reason: i.countTo !== undefined ? 'count' : 'adjust', ref: i.ref || null });
      return { result: { sku: it.sku, location: where, lot: m.lot, change: delta, now: r6(current + delta) }, id: it.sku, action: 'adjust', before: { qty: current }, after: { qty: r6(current + delta) }, summary: `${delta > 0 ? 'added' : 'removed'} ${Math.abs(delta)} ${it.uom} ${it.sku}${m.lot ? ` lot ${m.lot}` : ''} in ${where}` };
    } }),

    // ---------------- purchasing and receiving
    listSuppliers: R({ perm: 'purchasing.read', module: 'purchasing', run: (db) => ({ suppliers: db.suppliers }) }),
    createSupplier: W({ perm: 'purchasing.create', module: 'purchasing', entity: 'supplier', run: (db, i) => {
      const c = code(i.code, 'code');
      if (db.suppliers.some((s) => s.code === c)) conflict(`Supplier ${c} already exists.`);
      const s = { code: c, name: text(i.name, 'name'), contact: i.contact ? String(i.contact).slice(0, 120) : null, terms: i.terms || cfg.invoices.terms, leadDays: i.leadDays ? num(i.leadDays, 'leadDays') : 0, active: true };
      db.suppliers.push(s);
      return { result: s, id: c, action: 'create', before: null, after: s, summary: `created supplier ${c} (${s.name})` };
    } }),
    listPurchaseOrders: R({ perm: 'purchasing.read', module: 'purchasing', run: (db, { status }) => ({ purchaseOrders: db.purchaseOrders.filter((p) => !status || p.status === status).map(poView) }) }),
    getPurchaseOrder: R({ perm: 'purchasing.read', module: 'purchasing', run: (db, { po }) => ({ ...poView(find(db.purchaseOrders, 'po', po, 'purchase order')), receipts: db.receipts.filter((r) => r.po === String(po).toUpperCase()) }) }),
    createPurchaseOrder: W({ perm: 'purchasing.create', module: 'purchasing', entity: 'purchase_order', run: (db, i) => {
      const sup = find(db.suppliers, 'code', i.supplier, 'supplier');
      if (!Array.isArray(i.lines) || !i.lines.length) bad('A purchase order needs at least one line.');
      const lines = i.lines.map((l, n) => {
        const it = item(db, l.sku);
        const uom = unitOk(l.uom || it.uom, `lines[${n}].uom`);
        convert(1, uom, it.uom, it.sku);
        return { line: n + 1, sku: it.sku, ordered: positive(l.qty, `lines[${n}].qty`), uom, priceCents: l.price === undefined ? it.costCents : toCents(l.price), received: 0 };
      });
      const p = { po: `PO-${++db.seq.po}`, supplier: sup.code, supplierName: sup.name, status: i.send ? 'sent' : 'draft', orderDate: today(), expected: dateOr(i.expected, 'expected', addDays(today(), sup.leadDays || 0)), lines };
      db.purchaseOrders.push(p);
      return { result: poView(p), id: p.po, action: 'create', before: null, after: p, summary: `created ${p.po} for ${sup.name} (${p.status})` };
    } }),
    sendPurchaseOrder: W({ perm: 'purchasing.send', module: 'purchasing', entity: 'purchase_order', run: (db, i) => {
      const p = find(db.purchaseOrders, 'po', i.po, 'purchase order');
      if (p.status !== 'draft') conflict(`${p.po} is ${p.status}; only a draft can be sent.`);
      p.status = 'sent';
      return { result: poView(p), id: p.po, action: 'send', before: { status: 'draft' }, after: { status: 'sent' }, summary: `sent ${p.po}; prices are now fixed` };
    } }),
    cancelPurchaseOrder: W({ perm: 'purchasing.cancel', module: 'purchasing', entity: 'purchase_order', needsReason: () => true, run: (db, i) => {
      const p = find(db.purchaseOrders, 'po', i.po, 'purchase order');
      if (!['draft', 'sent'].includes(p.status) || p.lines.some((l) => l.received > 0)) conflict(`${p.po} is ${p.status}${p.lines.some((l) => l.received > 0) ? ' and has receipts' : ''}; it can't be cancelled.`);
      const from = p.status;
      p.status = 'cancelled';
      return { result: poView(p), id: p.po, action: 'cancel', before: { status: from }, after: { status: 'cancelled' }, summary: `cancelled ${p.po}` };
    } }),
    closePurchaseOrder: W({ perm: 'purchasing.close', module: 'purchasing', entity: 'purchase_order', needsReason: () => true, run: (db, i) => {
      const p = find(db.purchaseOrders, 'po', i.po, 'purchase order');
      if (p.status !== 'partial') conflict(`${p.po} is ${p.status}; only a partly received order can be short-closed.`);
      p.status = 'closed';
      return { result: poView(p), id: p.po, action: 'close', before: { status: 'partial' }, after: { status: 'closed' }, summary: `short-closed ${p.po}` };
    } }),
    receivePo: W({ perm: 'receiving.receive', module: 'receiving', tool: 'receive_po', entity: 'purchase_order', run: (db, i, ctx) => {
      const p = find(db.purchaseOrders, 'po', i.po, 'purchase order');
      if (!['sent', 'partial'].includes(p.status)) conflict(`${p.po} is ${p.status}; only sent or partly received orders can be received.`);
      if (!Array.isArray(i.lines) || !i.lines.length) bad('Give at least one line to receive.');
      const before = clone(p);
      const tol = cfg.receiving.overReceiptTolerancePct / 100;
      const hold = firstLoc('hold');
      const out = [];
      i.lines.forEach((l, n) => {
        const it = item(db, l.sku ?? (p.lines.find((x) => x.line === l.line) || {}).sku);
        const candidates = p.lines.filter((x) => (l.line ? x.line === Number(l.line) : x.sku === it.sku));
        if (!candidates.length) bad(`${p.po} has no line for ${it.sku}.`);
        const line = candidates.find((x) => x.received < x.ordered) || candidates[0];
        const qty = positive(l.qty, `lines[${n}].qty`);
        const max = r6(line.ordered * (1 + tol));
        if (r6(line.received + qty) > max + 1e-9) conflict(`${it.sku}: receiving ${qty} ${line.uom} would make ${r6(line.received + qty)} of ${line.ordered} ordered (most allowed ${max}).`);
        const stockQty = convert(qty, line.uom, it.uom, it.sku);
        const inspect = matches(cfg.receiving.inspect, it.sku);
        const where = inspect ? hold : loc(l.location || firstLoc('receiving')).code;
        if (loc(where).type === 'shipping') bad(`Don't receive into ${where}; it is the shipping area.`);
        if (it.tracking === 'lot' && !l.lot) bad(`${it.sku} is lot-tracked: give the lot (heat lot) for lines[${n}].`);
        if (it.tracking === 'serial') {
          const serials = Array.isArray(l.serials) ? l.serials.map(String) : [];
          if (!Number.isInteger(stockQty) || serials.length !== stockQty || new Set(serials).size !== stockQty) bad(`${it.sku} is serial-tracked: give exactly ${stockQty} different serials.`);
          for (const s of serials) move(db, ctx, { sku: it.sku, qty: 1, to: where, lot: l.lot || null, serial: s, reason: 'receipt', ref: p.po });
        } else move(db, ctx, { sku: it.sku, qty: stockQty, to: where, lot: l.lot || null, reason: 'receipt', ref: p.po });
        line.received = r6(line.received + qty);
        out.push({ line: line.line, sku: it.sku, qty, uom: line.uom, stockQty, stockUom: it.uom, location: where, lot: l.lot || null, serials: l.serials || [], hold: inspect });
      });
      p.status = p.lines.every((x) => x.received >= x.ordered - 1e-9) ? 'received' : 'partial';
      const receipt = { receipt: `RCV-${++db.seq.receipt}`, po: p.po, at: now().toISOString(), receiver: ctx.actor, packingSlip: i.packingSlip || null, lines: out };
      db.receipts.push(receipt);
      const heldNote = out.some((x) => x.hold) ? ` ${out.filter((x) => x.hold).map((x) => x.sku).join(', ')} went to ${hold} until it is inspected.` : '';
      return { result: { ...receipt, status: p.status, note: heldNote.trim() || undefined }, id: p.po, action: 'receive', before, after: p, summary: `received ${out.map((x) => `${x.qty} ${x.uom} ${x.sku}${x.lot ? ` lot ${x.lot}` : ''}`).join(', ')} on ${p.po}` };
    } }),

    // ---------------- production
    listWorkOrders: R({ perm: 'production.read', module: 'production', run: (db, { status }) => ({ workOrders: db.workOrders.filter((w) => !status || w.status === status) }) }),
    getWorkOrder: R({ perm: 'production.read', module: 'production', run: (db, { wo }) => find(db.workOrders, 'wo', wo, 'work order') }),
    createWorkOrder: W({ perm: 'production.create', module: 'production', tool: 'create_work_order', entity: 'work_order', run: (db, i, ctx) => {
      const it = item(db, i.sku);
      if (!['finished', 'part'].includes(it.type)) bad(`${it.sku} is a ${it.type} item; only parts and finished goods are made.`);
      if (!it.active) conflict(`${it.sku} is inactive.`);
      const wo = { wo: `WO-${++db.seq.wo}`, sku: it.sku, qty: positive(i.qty, 'qty'), due: dateOr(i.due, 'due'), status: 'planned', bomRev: null, components: null, routing: null, step: null, qtyGood: 0, qtyScrap: 0, output: i.location ? loc(i.location).code : it.defaultLocation || firstLoc('finished') || firstLoc('storage'), consumed: [], log: [] };
      db.workOrders.push(wo);
      if (i.release) release(db, wo, ctx);
      return { result: wo, id: wo.wo, action: 'create', before: null, after: wo, summary: `created ${wo.wo} for ${wo.qty} ${it.sku} (${wo.status})` };
    } }),
    moveWorkOrder: W({ perm: 'production.move', module: 'production', tool: 'move_work_order', entity: 'work_order', needsReason: (i) => i.to === 'cancelled' || Number(i.qtyScrap) > 0, run: (db, i, ctx) => {
      const wo = find(db.workOrders, 'wo', i.wo, 'work order');
      const before = clone(wo);
      const from = wo.status;
      const to = String(i.to || '');
      if (!WO_MOVES[from].includes(to)) conflict(`${wo.wo} is ${from}; it can move to: ${WO_MOVES[from].join(', ') || 'nothing (it is closed)'}.`);
      const steps = wo.routing || [];
      const stepName = (n) => {
        const s = steps.find((x) => x.step === n);
        return s ? `${s.step} ${s.workCenter}` : String(n);
      };
      const checkSkip = (fromStep, target) => {
        const between = steps.filter((s) => s.step > (fromStep ?? -Infinity) && s.step < target);
        const skipped = between.filter((s) => !s.optional);
        if (skipped.length) conflict(`${wo.wo} can't skip step ${skipped.map((s) => stepName(s.step)).join(', ')}.`);
      };
      let did = `${from} -> ${to}`;
      if (to === 'released' && from === 'planned') release(db, wo, ctx);
      if (to === 'planned') Object.assign(wo, { bomRev: null, components: null, routing: null, step: null });
      if (to === 'in_progress' && steps.length) {
        let target;
        if (from === 'released') target = i.step !== undefined ? Number(i.step) : wo.step ?? steps[0].step;
        else target = i.step !== undefined ? Number(i.step) : (steps.find((s) => s.step > wo.step) || {}).step;
        if (target === undefined) conflict(`${wo.wo} is on its last step (${stepName(wo.step)}); move it to done.`);
        if (!steps.some((s) => s.step === target)) bad(`${wo.wo} has no step ${target}. Steps: ${steps.map((s) => stepName(s.step)).join(', ')}.`);
        if (from === 'in_progress' && target <= wo.step) conflict(`${wo.wo} is at step ${stepName(wo.step)}; steps only move forward.`);
        if (wo.step === null || target !== wo.step) checkSkip(wo.step, target);
        wo.step = target;
        did = `${from} -> in_progress at step ${stepName(target)}`;
      }
      if (to === 'done') {
        const last = steps.length ? steps[steps.length - 1].step : null;
        if (steps.length && wo.step !== last) checkSkip(wo.step, last + 1);
        const good = i.qtyGood === undefined ? wo.qty : num(i.qtyGood, 'qtyGood');
        const scrap = i.qtyScrap === undefined ? 0 : num(i.qtyScrap, 'qtyScrap');
        if (good < 0 || scrap < 0 || good + scrap <= 0) bad('A finished work order needs a good or scrap quantity above 0.');
        const it = item(db, wo.sku);
        const consumed = [];
        if (cfg.production.backflush) {
          for (const c of wo.components || []) {
            const comp = item(db, c.sku);
            const need = convert(r6(c.qty * (good + scrap) * (1 + c.scrapPct / 100)), c.uom, comp.uom, comp.sku);
            for (const a of allocate(db, comp.sku, need, { purpose: 'issue' })) {
              move(db, ctx, { sku: comp.sku, qty: a.qty, from: a.location, lot: a.lot, serial: a.serial, reason: 'issue', ref: wo.wo });
              consumed.push({ sku: comp.sku, qty: a.qty, uom: comp.uom, lot: a.lot, location: a.location });
            }
          }
        }
        const madeFrom = [...new Set(consumed.map((c) => c.lot).filter(Boolean))];
        let outLot = null;
        if (good > 0) {
          if (it.tracking === 'serial') {
            if (!Number.isInteger(good)) bad(`${it.sku} is serial-tracked: good quantity must be whole.`);
            for (let n = 1; n <= good; n++) move(db, ctx, { sku: it.sku, qty: 1, to: i.location ? loc(i.location).code : wo.output, serial: `${wo.wo}-${String(n).padStart(3, '0')}`, reason: 'production', ref: wo.wo, madeFrom });
          } else {
            outLot = it.tracking === 'lot' ? wo.wo : null;
            move(db, ctx, { sku: it.sku, qty: good, to: i.location ? loc(i.location).code : wo.output, lot: outLot, reason: 'production', ref: wo.wo, madeFrom });
          }
        }
        Object.assign(wo, { qtyGood: good, qtyScrap: scrap, consumed, lot: outLot, doneAt: now().toISOString() });
        did = `done: ${good} good${scrap ? `, ${scrap} scrap` : ''}`;
      }
      wo.status = to;
      wo.log.push({ at: now().toISOString(), actor: ctx.actor, from, to, step: wo.step, note: i.note ? String(i.note).slice(0, 200) : null });
      return { result: { ...clone(wo), from }, id: wo.wo, action: 'move', before, after: wo, summary: `${wo.wo} ${did}` };
    } }),

    // ---------------- sales and shipping
    listCustomers: R({ perm: 'sales.read', module: 'sales', run: (db) => ({ customers: db.customers }) }),
    createCustomer: W({ perm: 'sales.create', module: 'sales', entity: 'customer', run: (db, i) => {
      const c = code(i.code, 'code');
      if (db.customers.some((x) => x.code === c)) conflict(`Customer ${c} already exists.`);
      const lines = (v) => (Array.isArray(v) ? v.map((x) => String(x).slice(0, 80)).slice(0, 5) : []);
      const cu = { code: c, name: text(i.name, 'name'), shipTo: lines(i.shipTo), billTo: lines(i.billTo || i.shipTo), terms: i.terms || cfg.invoices.terms, taxExempt: !!i.taxExempt, active: true };
      db.customers.push(cu);
      return { result: cu, id: c, action: 'create', before: null, after: cu, summary: `created customer ${c} (${cu.name})` };
    } }),
    listSalesOrders: R({ perm: 'sales.read', module: 'sales', run: (db, { status }) => ({ salesOrders: db.salesOrders.filter((s) => !status || s.status === status).map(soView) }) }),
    getSalesOrder: R({ perm: 'sales.read', module: 'sales', run: (db, { so }) => ({ ...soView(find(db.salesOrders, 'so', so, 'sales order')), shipments: db.shipments.filter((s) => s.so === String(so).toUpperCase()) }) }),
    pickList: R({ perm: 'shipping.read', module: 'shipping', run: (db, { so }) => {
      const s = find(db.salesOrders, 'so', so, 'sales order');
      const lines = [];
      for (const l of s.lines.filter((x) => x.shipped < x.qty)) {
        try {
          for (const a of allocate(db, l.sku, r6(l.qty - l.shipped), { purpose: 'ship' })) lines.push({ line: l.line, ...a });
        } catch (err) {
          lines.push({ line: l.line, sku: l.sku, qty: r6(l.qty - l.shipped), short: err.message });
        }
      }
      return { so: s.so, status: 'open', lines };
    } }),
    createSalesOrder: W({ perm: 'sales.create', module: 'sales', tool: 'create_sales_order', entity: 'sales_order', run: (db, i) => {
      const key = String(i.customer ?? '').trim();
      const cu = db.customers.find((c) => c.code === key.toUpperCase() || c.name.toLowerCase() === key.toLowerCase()) || notFound(`No customer ${key}. Customers: ${db.customers.map((c) => `${c.code} (${c.name})`).join(', ') || 'none yet'}.`);
      if (!Array.isArray(i.lines) || !i.lines.length) bad('A sales order needs at least one line.');
      const lines = i.lines.map((l, n) => {
        const it = item(db, l.sku);
        if (!it.active) conflict(`${it.sku} is inactive.`);
        return { line: n + 1, sku: it.sku, qty: positive(l.qty, `lines[${n}].qty`), priceCents: l.price === undefined || l.price === null ? it.priceCents : toCents(l.price), shipped: 0, invoiced: 0 };
      });
      const so = { so: `SO-${++db.seq.so}`, customer: cu.code, customerName: cu.name, poRef: i.poRef ? String(i.poRef).slice(0, 40) : null, orderDate: today(), due: dateOr(i.due, 'due'), status: 'open', lines };
      db.salesOrders.push(so);
      return { result: soView(so), id: so.so, action: 'create', before: null, after: so, summary: `created ${so.so} for ${cu.name}: ${lines.map((l) => `${l.qty} ${l.sku}`).join(', ')}` };
    } }),
    cancelSalesOrder: W({ perm: 'sales.cancel', module: 'sales', entity: 'sales_order', needsReason: () => true, run: (db, i) => {
      const so = find(db.salesOrders, 'so', i.so, 'sales order');
      if (!['draft', 'open'].includes(so.status) || so.lines.some((l) => l.shipped > 0)) conflict(`${so.so} is ${so.status}; only an order with nothing shipped can be cancelled.`);
      const from = so.status;
      so.status = 'cancelled';
      return { result: soView(so), id: so.so, action: 'cancel', before: { status: from }, after: { status: 'cancelled' }, summary: `cancelled ${so.so}` };
    } }),
    listShipments: R({ perm: 'shipping.read', module: 'shipping', run: (db, { so }) => ({ shipments: db.shipments.filter((s) => !so || s.so === String(so).toUpperCase()) }) }),
    getShipment: R({ perm: 'shipping.read', module: 'shipping', run: (db, { shipment }) => find(db.shipments, 'shipment', shipment, 'shipment') }),
    shipOrder: W({ perm: 'shipping.ship', module: 'shipping', tool: 'ship_order', entity: 'sales_order', run: (db, i, ctx) => {
      const so = find(db.salesOrders, 'so', i.so, 'sales order');
      if (!['open', 'partial'].includes(so.status)) conflict(`${so.so} is ${so.status}; only open orders can ship.`);
      const before = clone(so);
      const carriers = cfg.shipping.carriers;
      const carrier = i.carrier ? String(i.carrier).trim() : carriers[0] || null;
      if (carrier && carriers.length && !carriers.some((c) => c.toLowerCase() === carrier.toLowerCase())) bad(`carrier must be one of: ${carriers.join(', ')}.`);
      const want = i.lines && i.lines.length ? i.lines : so.lines.filter((l) => l.shipped < l.qty).map((l) => ({ sku: l.sku, qty: r6(l.qty - l.shipped) }));
      if (!want.length) conflict(`${so.so} has nothing left to ship.`);
      const lines = [];
      want.forEach((w, n) => {
        const it = item(db, w.sku);
        const qty = positive(w.qty, `lines[${n}].qty`);
        const line = so.lines.find((l) => l.sku === it.sku && l.shipped < l.qty) || so.lines.find((l) => l.sku === it.sku);
        if (!line) bad(`${so.so} has no line for ${it.sku}.`);
        if (r6(line.shipped + qty) > line.qty + 1e-9) conflict(`${it.sku}: shipping ${qty} is more than the ${r6(line.qty - line.shipped)} still open on ${so.so}.`);
        for (const a of allocate(db, it.sku, qty, { purpose: 'ship', location: w.location, lot: w.lot })) {
          move(db, ctx, { sku: it.sku, qty: a.qty, from: a.location, lot: a.lot, serial: a.serial, reason: 'ship', ref: so.so });
          lines.push({ line: line.line, sku: it.sku, qty: a.qty, lot: a.lot, serial: a.serial, location: a.location });
        }
        line.shipped = r6(line.shipped + qty);
      });
      so.status = so.lines.every((l) => l.shipped >= l.qty - 1e-9) ? 'shipped' : 'partial';
      const cu = db.customers.find((c) => c.code === so.customer) || {};
      const sh = { shipment: `SH-${++db.seq.shipment}`, so: so.so, customer: so.customer, customerName: so.customerName, shipTo: cu.shipTo || [], at: now().toISOString(), date: today(), carrier, tracking: i.tracking ? String(i.tracking).slice(0, 100) : null, packages: Array.isArray(i.packages) ? i.packages.slice(0, 50) : [], lines, status: 'shipped' };
      db.shipments.push(sh);
      const hook = carrier ? carrierHook(carrier) || {} : {};
      const note = !carrier || sh.tracking
        ? undefined
        : hook.live
          ? `${carrier} is configured in the owner portal and live carrier calls are on: the label and tracking number are being bought from ${carrier} (this hookup is not verified against the live ${carrier} service yet).`
          : hook.configured
            ? `${carrier} is configured in the owner portal (a real carrier). Live carrier calls are off (ERP_CARRIER_LIVE), so no tracking number yet; the label file is saved as before.`
            : `${carrier} is not hooked up yet, so there is no tracking number. Hook up ${carrier} in the owner portal to buy real labels.`;
      if (hook.live && !sh.tracking) sh.carrierStatus = 'buying label';
      return { result: { ...sh, status: so.status, note }, id: so.so, action: 'ship', before, after: so, summary: `shipped ${lines.map((l) => `${l.qty} ${l.sku}${l.lot ? ` lot ${l.lot}` : ''}`).join(', ')} on ${sh.shipment} to ${so.customerName}` };
    } }),

    // Internal: the carrier adapter records what the carrier sent back. Not a REST route or an MCP tool.
    setShipmentTracking: W({ perm: 'shipping.ship', module: 'shipping', entity: 'shipment', run: (db, i) => {
      const sh = find(db.shipments, 'shipment', i.shipment, 'shipment');
      const before = { tracking: sh.tracking, carrierStatus: sh.carrierStatus || null };
      sh.tracking = i.tracking ? String(i.tracking).slice(0, 100) : sh.tracking;
      sh.carrierStatus = i.error ? `label not bought: ${String(i.error).slice(0, 200)}` : 'label bought';
      return { result: clone(sh), id: sh.shipment, action: 'carrier', before, after: { tracking: sh.tracking, carrierStatus: sh.carrierStatus }, summary: `${sh.carrier} ${i.error ? 'did not make a label' : `label bought, tracking ${sh.tracking}`} for ${sh.shipment}` };
    } }),

    // ---------------- labels
    listLabelJobs: R({ perm: 'labels.read', module: 'labels', run: (db, { ref }) => ({ jobs: db.labelJobs.filter((j) => !ref || j.ref === ref).map(({ zpl: _z, ...j }) => j) }) }),
    labelOutput: R({ perm: 'labels.read', module: 'labels', run: (db, { job, format }) => {
      const j = db.labelJobs.find((x) => x.job === job) || notFound(`No label job ${job}.`);
      const f = format || j.format;
      if (f === 'zpl') return { contentType: 'text/plain; charset=utf-8', body: j.zpl || zpl({ ...j.content, copies: j.copies, size: cfg.labels.size, dpi: cfg.labels.dpi }) };
      if (f === 'pdf') return { contentType: 'application/pdf', body: pdf({ ...j.content, copies: j.copies, size: cfg.labels.size }) };
      return bad('format must be zpl or pdf.');
    } }),
    printLabels: W({ perm: 'labels.print', module: 'labels', tool: 'print_labels', entity: 'label_job', needsReasonDb: (db, i) => db.labelJobs.some((j) => j.kind === i.kind && j.ref === i.ref), run: (db, i, ctx) => {
      const kind = String(i.kind || '');
      const ref = String(i.ref ?? '').trim();
      const copies = i.copies === undefined ? 1 : Math.floor(positive(i.copies, 'copies'));
      if (copies > 500) bad('copies can be at most 500.');
      const format = i.format || cfg.labels.format;
      if (!['zpl', 'pdf'].includes(format)) bad('format must be zpl or pdf.');
      const printers = cfg.labels.printers;
      const fallback = { shipment: 'shipping', lot: 'receiving', item: 'receiving', location: 'receiving', work_order: 'receiving' }[kind];
      const printer = !i.printer || i.printer === 'default' ? (printers.includes(fallback) ? fallback : printers[0] || 'default') : String(i.printer);
      if (printers.length && !printers.includes(printer)) bad(`printer must be one of: ${printers.join(', ')}.`);
      const content = labelContent(db, kind, ref);
      const reprint = db.labelJobs.some((j) => j.kind === kind && j.ref === content.ref);
      const job = { job: `LBL-${++db.seq.job}`, kind, ref: content.ref, copies, format, printer, status: 'queued', at: now().toISOString(), actor: ctx.actor, reprint, content: { title: content.title, lines: content.lines, barcode: content.barcode, gs1: content.gs1 } };
      if (format === 'zpl') job.zpl = zpl({ ...job.content, copies, size: cfg.labels.size, dpi: cfg.labels.dpi });
      db.labelJobs.push(job);
      const note = `Saved as ${job.job}. The ${printer} printer is not hooked up yet (owner portal), so get the file at /api/labels/jobs/${job.job}/output.`;
      return { result: { ...job, note }, id: job.ref, action: reprint ? 'reprint' : 'print', before: null, after: { job: job.job, kind, ref: job.ref, copies, format, printer }, summary: `${copies} ${format} label(s) for ${kind.replace('_', ' ')} ${job.ref} to ${printer}${reprint ? ' (reprint)' : ''}` };
    } }),

    // ---------------- invoices
    listInvoices: R({ perm: 'invoices.read', module: 'invoices', run: (db, { status }) => ({ invoices: db.invoices.filter((x) => !status || x.status === status) }) }),
    getInvoice: R({ perm: 'invoices.read', module: 'invoices', run: (db, { invoice }) => invoiceOf(db, invoice) }),
    createInvoice: W({ perm: 'invoices.create', module: 'invoices', entity: 'invoice', run: (db, i) => {
      let so;
      let want;
      let shipment = null;
      if (i.shipment) {
        const sh = find(db.shipments, 'shipment', i.shipment, 'shipment');
        if (db.invoices.some((x) => x.shipment === sh.shipment && x.status !== 'void')) conflict(`${sh.shipment} is already on an invoice.`);
        so = find(db.salesOrders, 'so', sh.so, 'sales order');
        shipment = sh.shipment;
        want = sh.lines.map((l) => ({ sku: l.sku, qty: l.qty }));
      } else {
        so = find(db.salesOrders, 'so', i.so, 'sales order');
        if (!Array.isArray(i.lines) || !i.lines.length) bad('Give a shipment, or a sales order with lines.');
        want = i.lines;
      }
      const cu = db.customers.find((c) => c.code === so.customer) || {};
      const billed = (sku) => r6(db.invoices.filter((x) => x.so === so.so && x.status !== 'void').flatMap((x) => x.lines).filter((l) => l.sku === sku).reduce((a, l) => a + l.qty, 0));
      const merged = new Map();
      for (const w of want) merged.set(item(db, w.sku).sku, r6((merged.get(item(db, w.sku).sku) || 0) + positive(w.qty, 'qty')));
      const lines = [...merged].map(([sku, qty]) => {
        const soLines = so.lines.filter((l) => l.sku === sku);
        if (!soLines.length) bad(`${so.so} has no line for ${sku}.`);
        const shipped = r6(soLines.reduce((a, l) => a + l.shipped, 0));
        if (r6(billed(sku) + qty) > shipped + 1e-9) conflict(`${sku}: invoicing ${qty} would bill more than the ${shipped} shipped (${billed(sku)} already invoiced).`);
        const priceCents = soLines[0].priceCents;
        const totalCents = Math.round(qty * priceCents);
        const taxCents = cu.taxExempt ? 0 : Math.round((totalCents * cfg.invoices.taxRatePct) / 100);
        return { sku, qty, priceCents, totalCents, taxCents };
      });
      const subtotalCents = lines.reduce((a, l) => a + l.totalCents, 0);
      const taxCents = lines.reduce((a, l) => a + l.taxCents, 0);
      const date = today();
      const terms = cu.terms || cfg.invoices.terms;
      const netDays = /^NET(\d+)$/.exec(terms);
      const inv = { id: `D-${++db.seq.draft}`, number: null, customer: so.customer, customerName: so.customerName, so: so.so, shipment, date, due: addDays(date, netDays ? Number(netDays[1]) : 0), terms, lines, subtotalCents, taxCents, totalCents: subtotalCents + taxCents, status: 'draft', balanceCents: subtotalCents + taxCents, payments: [], notes: null };
      db.invoices.push(inv);
      return { result: inv, id: inv.id, action: 'create', before: null, after: inv, summary: `draft invoice ${inv.id} for ${so.so}: $${(inv.totalCents / 100).toFixed(2)}` };
    } }),
    updateInvoice: W({ perm: 'invoices.create', module: 'invoices', entity: 'invoice', run: (db, i) => {
      const inv = invoiceOf(db, i.invoice);
      if (inv.status !== 'draft') conflict(`${inv.number || inv.id} is ${inv.status}; a posted invoice is never edited. Fix it with a credit note.`);
      const before = clone(inv);
      if (i.notes !== undefined) inv.notes = String(i.notes).slice(0, 500);
      if (i.due !== undefined) inv.due = dateOr(i.due, 'due');
      return { result: inv, id: inv.id, action: 'update', before, after: inv, summary: `edited draft ${inv.id}` };
    } }),
    postInvoice: W({ perm: 'invoices.post', module: 'invoices', entity: 'invoice', run: (db, i) => {
      const inv = invoiceOf(db, i.invoice);
      if (inv.status !== 'draft') conflict(`${inv.number || inv.id} is ${inv.status}; only a draft can be posted.`);
      const before = clone(inv);
      // Numbers come from the counter inside this transaction, so a rollback never leaves a gap.
      inv.number = cfg.invoices.numbering.replace('{yyyy}', inv.date.slice(0, 4)).replace('{seq}', String(++db.seq.invoice).padStart(4, '0'));
      inv.status = 'posted';
      const so = db.salesOrders.find((s) => s.so === inv.so);
      for (const l of inv.lines) {
        const line = so.lines.find((x) => x.sku === l.sku);
        line.invoiced = r6((line.invoiced || 0) + l.qty);
      }
      if (so.status === 'shipped' && so.lines.every((l) => (l.invoiced || 0) >= l.shipped - 1e-9)) so.status = 'invoiced';
      return { result: inv, id: inv.number, action: 'post', before, after: inv, summary: `posted ${inv.number} ($${(inv.totalCents / 100).toFixed(2)})` };
    } }),
    voidInvoice: W({ perm: 'invoices.void', module: 'invoices', entity: 'invoice', needsReason: () => true, run: (db, i) => {
      const inv = invoiceOf(db, i.invoice);
      if (!['draft', 'posted'].includes(inv.status) || inv.payments.length) conflict(`${inv.number || inv.id} is ${inv.status}${inv.payments.length ? ' with payments' : ''}; it can't be voided.`);
      const before = clone(inv);
      if (inv.status === 'posted') {
        const so = db.salesOrders.find((s) => s.so === inv.so);
        for (const l of inv.lines) so.lines.find((x) => x.sku === l.sku).invoiced -= l.qty;
        if (so.status === 'invoiced') so.status = 'shipped';
      }
      inv.status = 'void';
      inv.balanceCents = 0;
      return { result: inv, id: inv.number || inv.id, action: 'void', before, after: inv, summary: `voided ${inv.number || inv.id}` };
    } }),
    recordPayment: W({ perm: 'invoices.pay', module: 'invoices', entity: 'invoice', run: (db, i) => {
      const inv = invoiceOf(db, i.invoice);
      if (!['posted', 'partially_paid'].includes(inv.status)) conflict(`${inv.number || inv.id} is ${inv.status}; payments go on posted invoices.`);
      const amountCents = toCents(positive(i.amount, 'amount'));
      if (amountCents > inv.balanceCents) conflict(`$${(amountCents / 100).toFixed(2)} is more than the $${(inv.balanceCents / 100).toFixed(2)} still owed.`);
      const method = String(i.method || 'check').toLowerCase();
      if (!PAY_METHODS.includes(method)) bad(`method must be one of: ${PAY_METHODS.join(', ')}.`);
      const digits = String(i.account || i.cardNumber || '').replace(/\D/g, '');
      const before = clone(inv);
      inv.payments.push({ date: dateOr(i.date, 'date', today()), amountCents, method, ref: i.ref ? String(i.ref).slice(0, 40) : null, last4: digits ? digits.slice(-4) : null });
      inv.balanceCents -= amountCents;
      inv.status = inv.balanceCents === 0 ? 'paid' : 'partially_paid';
      return { result: inv, id: inv.number, action: 'payment', before, after: inv, summary: `payment $${(amountCents / 100).toFixed(2)} on ${inv.number}` };
    } }),

    // ---------------- reports and audit
    late: R({ perm: 'reports.read', tool: 'whats_late', run: (db, { asOf, horizonDays = 0 }) => {
      const day = dateOr(asOf, 'asOf', today());
      const horizon = num(horizonDays, 'horizonDays');
      const cutoff = addDays(day, horizon);
      const rows = [];
      if (cfg.modules.purchasing) for (const p of db.purchaseOrders) if (['sent', 'partial'].includes(p.status) && p.expected && p.expected <= cutoff) rows.push({ type: 'purchase_order', id: p.po, due: p.expected, who: p.supplierName, open: p.lines.filter((l) => l.received < l.ordered).map((l) => `${r6(l.ordered - l.received)} ${l.uom} ${l.sku}`).join(', '), status: p.status });
      if (cfg.modules.production) for (const w of db.workOrders) if (['planned', 'released', 'in_progress'].includes(w.status) && w.due && w.due <= cutoff) rows.push({ type: 'work_order', id: w.wo, due: w.due, who: w.sku, open: `${w.qty} ${w.sku}`, status: w.status });
      if (cfg.modules.sales) for (const s of db.salesOrders) if (['open', 'partial'].includes(s.status) && s.due && s.due <= cutoff) rows.push({ type: 'sales_order', id: s.so, due: s.due, who: s.customerName, open: s.lines.filter((l) => l.shipped < l.qty).map((l) => `${r6(l.qty - l.shipped)} ${l.sku}`).join(', '), status: s.status });
      for (const r of rows) {
        r.daysLate = daysBetween(r.due, day);
        r.late = r.daysLate > 0;
      }
      rows.sort((a, b) => b.daysLate - a.daysLate || a.id.localeCompare(b.id));
      const problems = db.stock.filter((s) => s.qty < 0).map((s) => `${s.sku} is below zero in ${s.location} (${s.qty})`);
      const low = db.items.filter((it) => it.reorderPoint > 0 && r6(onHand(db, it.sku) - held(db, it.sku)) < it.reorderPoint).map((it) => ({ sku: it.sku, available: r6(onHand(db, it.sku) - held(db, it.sku)), reorderPoint: it.reorderPoint }));
      return { asOf: day, horizonDays: horizon, late: rows.filter((r) => r.late).length, rows, problems, low };
    } }),
    searchAudit: R({ perm: 'audit.read', tool: 'search_audit', run: (db, { entity, id, tool, actor, text: t, since, limit = 50, offset = 0 }) => {
      const q = String(t || '').toLowerCase();
      const from = dateOr(since, 'since');
      const rows = db.audit.filter((a) => (!entity || a.entity === entity) && (!id || a.entityId === id || String(a.summary).includes(id)) && (!tool || a.tool === tool || a.endpoint === tool) && (!actor || a.actor === actor) && (!from || a.at.slice(0, 10) >= from) && (!q || `${a.reason || ''} ${a.summary}`.toLowerCase().includes(q)));
      const start = Math.max(0, num(offset, 'offset'));
      const n = Math.min(500, Math.max(1, num(limit, 'limit')));
      return { count: rows.length, entries: rows.slice().reverse().slice(start, start + n) };
    } }),
    dashboard: R({ perm: 'reports.read', run: (db) => {
      const late = OPS.late.run(db, {});
      return {
        plant: cfg.plant.name,
        today: today(),
        modules: Object.keys(cfg.modules).filter((m) => cfg.modules[m]),
        counts: { items: db.items.length, openPurchaseOrders: db.purchaseOrders.filter((p) => ['sent', 'partial'].includes(p.status)).length, openWorkOrders: db.workOrders.filter((w) => ['planned', 'released', 'in_progress'].includes(w.status)).length, openSalesOrders: db.salesOrders.filter((s) => ['open', 'partial'].includes(s.status)).length, shipmentsToday: db.shipments.filter((s) => s.date === today()).length },
        late: late.rows.slice(0, 20),
        low: late.low,
        stock: db.items.map((i) => ({ sku: i.sku, name: i.name, uom: i.uom, onHand: onHand(db, i.sku), onHold: held(db, i.sku) })),
        workOrders: cfg.modules.production ? db.workOrders.filter((w) => w.status !== 'done' && w.status !== 'cancelled').map((w) => ({ wo: w.wo, sku: w.sku, qty: w.qty, due: w.due, status: w.status, step: w.step })) : [],
        audit: db.audit.slice(-12).reverse().map((a) => ({ at: a.at, actor: a.actor, summary: a.summary, reason: a.reason }))
      };
    } })
  };

  /** Release a work order: copy the active BOM and routing, so later edits don't change it. */
  function release(db, wo) {
    const bom = activeBom(db, wo.sku);
    wo.bomRev = bom ? bom.rev : null;
    wo.components = bom ? clone(bom.lines) : [];
    wo.routing = cfg.production.routing ? clone(routingOf(db, wo.sku)) : [];
    wo.status = 'released';
  }

  function invoiceOf(db, key) {
    const k = String(key ?? '').trim().toUpperCase();
    return db.invoices.find((x) => x.id === k || x.number === k) || notFound(`No invoice ${key}.`);
  }

  function labelContent(db, kind, ref) {
    switch (kind) {
      case 'item': {
        const it = item(db, ref);
        return { ref: it.sku, title: it.sku, lines: [it.name, `Type: ${it.type}   Unit: ${it.uom}`], barcode: it.sku };
      }
      case 'lot': {
        const l = db.lots[ref];
        const qty = l ? r6(db.stock.filter((s) => s.lot === ref).reduce((a, s) => a + s.qty, 0)) : 0;
        if (!l || qty <= 0) notFound(`No lot ${ref} in stock to label.`);
        const it = item(db, l.sku);
        const onHold = db.stock.some((s) => s.lot === ref && s.qty > 0 && loc(s.location).type === 'hold');
        const gs1 = cfg.labels.gs1 && it.gtin ? { gtin: it.gtin, lot: ref } : undefined;
        return { ref, title: `LOT ${ref}`, lines: [it.sku, it.name, `On hand: ${qty} ${it.uom}`, `From: ${l.source} ${l.ref || ''}`.trim(), ...(onHold ? ['QA HOLD - DO NOT USE'] : [])], barcode: ref, gs1 };
      }
      case 'location': {
        const l = loc(ref);
        return { ref: l.code, title: l.code, lines: [`Location type: ${l.type}`], barcode: l.code };
      }
      case 'work_order': {
        const w = find(db.workOrders, 'wo', ref, 'work order');
        return { ref: w.wo, title: w.wo, lines: [`${w.qty} x ${w.sku}`, item(db, w.sku).name, `Due: ${w.due || 'not set'}   Status: ${w.status}`], barcode: w.wo };
      }
      case 'shipment': {
        const s = find(db.shipments, 'shipment', ref, 'shipment');
        const lots = [...new Set(s.lines.map((l) => l.lot).filter(Boolean))];
        return { ref: s.shipment, title: 'SHIP TO', lines: [s.customerName, ...s.shipTo, '', `From: ${cfg.plant.name}`, `${s.carrier || 'Carrier'}: ${s.tracking || 'not hooked up yet - no tracking'}`, `Order ${s.so}   Shipment ${s.shipment}`, ...(lots.length ? [`Lots: ${lots.join(', ')}`] : [])], barcode: s.shipment };
      }
      default:
        return bad('kind must be one of: item, lot, location, work_order, shipment.');
    }
  }

  // ------------------------------------------------------------ the two doors in
  function guard(op, name, ctx) {
    if (!op) notFound(`No operation ${name}.`);
    if (op.module && !cfg.modules[op.module]) notFound(`The ${op.module} module is off in this plant's config.`);
    const role = ctx.role || 'owner';
    if (!cfg.roles[role]) throw new ErpError(403, `Unknown role ${role}.`);
    if (!allows(cfg.roles[role], op.perm)) throw new ErpError(403, `The ${role} role can't do ${op.perm}.`);
    return role;
  }

  function read(name, input = {}, ctx = {}) {
    const op = OPS[name];
    guard(op && op.kind === 'read' ? op : null, name, ctx);
    const out = op.run(store.read(), input || {}, ctx);
    return out && out.body instanceof Uint8Array ? out : clone(out);
  }

  function write(name, input = {}, ctx = {}) {
    const op = OPS[name];
    const role = guard(op && op.kind === 'write' ? op : null, name, ctx);
    const actor = String(ctx.actor || 'local-user').slice(0, 80);
    const reason = String(ctx.reason ?? '').trim().slice(0, 500);
    const why = role === 'ops-agent' ? 'The ops agent must give a reason' : (op.needsReason && op.needsReason(input || {})) || (op.needsReasonDb && op.needsReasonDb(store.read(), input || {})) ? 'This change needs a reason' : null;
    if (why && reason.length < 3) bad(`${why} (why, 3 to 500 characters). It goes in the audit log.`);
    const key = ctx.requestId ? String(ctx.requestId).slice(0, 200) : null;
    if (key) {
      const hit = store.read().idempotency.find((k) => k.key === key);
      if (hit) {
        if (hit.op !== name) throw new ErpError(422, 'That Idempotency-Key was already used for a different change.');
        ctx.replayed = true;
        return clone(hit.result);
      }
    }
    return store.transaction((db) => {
      const out = op.run(db, input || {}, { ...ctx, actor, role, reason });
      db.audit.push({
        id: `A-${++db.seq.audit}`,
        at: now().toISOString(),
        actor,
        role,
        tool: op.tool || null,
        endpoint: ctx.endpoint || name,
        entity: op.entity,
        entityId: out.id ?? null,
        action: out.action,
        before: mask(clone(out.before ?? null)),
        after: mask(clone(out.after ?? null)),
        reason: maskText(reason) || null,
        requestId: key,
        summary: maskText(out.summary)
      });
      if (key) {
        db.idempotency.push({ key, op: name, result: clone(out.result) });
        if (db.idempotency.length > 500) db.idempotency.splice(0, db.idempotency.length - 500);
      }
      return clone(out.result);
    });
  }

  /** Check the books: stock must equal the sum of all moves, and the stock rules must hold. */
  function verify() {
    const db = store.read();
    const problems = [];
    const sums = new Map();
    const k = (sku, where, lot, serial) => `${sku}|${where}|${lot || ''}|${serial || ''}`;
    for (const m of db.moves) {
      if (m.from) sums.set(k(m.sku, m.from, m.lot, m.serial), r6((sums.get(k(m.sku, m.from, m.lot, m.serial)) || 0) - m.qty));
      if (m.to) sums.set(k(m.sku, m.to, m.lot, m.serial), r6((sums.get(k(m.sku, m.to, m.lot, m.serial)) || 0) + m.qty));
    }
    for (const s of db.stock) if (Math.abs((sums.get(k(s.sku, s.location, s.lot, s.serial)) || 0) - s.qty) > 1e-6) problems.push(`stock row ${k(s.sku, s.location, s.lot, s.serial)} is ${s.qty} but its moves add up to ${sums.get(k(s.sku, s.location, s.lot, s.serial)) || 0}`);
    for (const [key, v] of sums) if (Math.abs(v) > 1e-6 && !db.stock.some((s) => k(s.sku, s.location, s.lot, s.serial) === key)) problems.push(`moves leave ${v} at ${key} but there is no stock row`);
    if (!cfg.inventory.allowNegative) for (const s of db.stock) if (s.qty < 0) problems.push(`${s.sku} is below zero in ${s.location}`);
    const serials = db.stock.filter((s) => s.serial && s.qty > 0).map((s) => `${s.sku}|${s.serial}`);
    if (new Set(serials).size !== serials.length) problems.push('a serial is in two places');
    return problems;
  }

  return { read, write, verify, today, ops: Object.fromEntries(Object.entries(OPS).map(([n, o]) => [n, { kind: o.kind, perm: o.perm, module: o.module || null, tool: o.tool || null }])), config: cfg };
}
