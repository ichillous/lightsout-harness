// Importing the plant's old data from spreadsheets (CSV): parse, map columns, dry run, apply.
// A dry run plays every row against a copy of today's data, so it finds every error and changes nothing.
// Apply writes one row per transaction (each with its audit entry) and pauses between batches, so the
// running app keeps answering everyone else while a big import goes in.
import { openStore } from './store.mjs';
import { createErp } from './erp.mjs';

export const MAX_ROWS = 20000;

/** Fields the owner can map, per target. `op` is the ERP write each row becomes. */
export const TARGETS = {
  items: {
    label: 'Items (parts, materials, finished goods)',
    op: 'createItem',
    fields: [
      { key: 'sku', label: 'SKU', required: true, aliases: ['sku', 'part', 'part number', 'part no', 'item', 'item number', 'code'] },
      { key: 'name', label: 'Name', required: true, aliases: ['name', 'description', 'desc', 'item name', 'part name'] },
      { key: 'type', label: 'Type (raw, part, finished, service)', aliases: ['type', 'item type', 'category'] },
      { key: 'uom', label: 'Unit', aliases: ['uom', 'unit', 'units', 'unit of measure'] },
      { key: 'cost', label: 'Cost', number: true, aliases: ['cost', 'unit cost', 'std cost'] },
      { key: 'price', label: 'Price', number: true, aliases: ['price', 'sell price', 'unit price', 'list price'] },
      { key: 'reorderPoint', label: 'Reorder point', number: true, aliases: ['reorder point', 'reorder', 'min', 'min qty'] },
      { key: 'leadDays', label: 'Lead time (days)', number: true, aliases: ['lead days', 'lead time', 'lead'] }
    ]
  },
  stock: {
    label: 'Stock on hand (sets each count)',
    op: 'adjustStock',
    fields: [
      { key: 'sku', label: 'SKU', required: true, aliases: ['sku', 'part', 'part number', 'item'] },
      { key: 'location', label: 'Location', required: true, aliases: ['location', 'loc', 'bin', 'warehouse location'] },
      { key: 'countTo', label: 'Quantity on hand', required: true, number: true, aliases: ['qty', 'quantity', 'on hand', 'onhand', 'count', 'qty on hand'] },
      { key: 'lot', label: 'Lot', aliases: ['lot', 'lot number', 'heat', 'heat lot', 'batch'] }
    ]
  },
  customers: {
    label: 'Customers',
    op: 'createCustomer',
    fields: [
      { key: 'code', label: 'Customer code', required: true, aliases: ['code', 'customer code', 'customer id', 'id', 'account'] },
      { key: 'name', label: 'Name', required: true, aliases: ['name', 'customer', 'customer name', 'company'] },
      { key: 'shipTo', label: 'Ship-to address (lines split by | )', lines: true, aliases: ['ship to', 'shipto', 'address', 'shipping address'] },
      { key: 'terms', label: 'Terms (NET30, COD)', aliases: ['terms', 'payment terms'] }
    ]
  }
};

/** RFC 4180 CSV: quoted fields, doubled quotes, commas and line breaks inside quotes. Also reads ; and tab files. */
export function parseCsv(text) {
  let s = String(text).replace(/^\uFEFF/, '');
  const firstLine = s.slice(0, s.indexOf('\n') === -1 ? s.length : s.indexOf('\n'));
  const counts = { ',': 0, ';': 0, '\t': 0 };
  for (const ch of firstLine) if (ch in counts) counts[ch]++;
  const sep = Object.entries(counts).sort((a, b) => b[1] - a[1])[0][1] ? Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0] : ',';
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
      continue;
    }
    if (c === '"' && field === '') quoted = true;
    else if (c === sep) {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.some((f) => f.trim() !== '')) rows.push(row);
      row = [];
      if (rows.length > MAX_ROWS + 1) break;
    } else field += c;
  }
  row.push(field);
  if (row.some((f) => f.trim() !== '')) rows.push(row);
  s = null;
  const header = (rows.shift() || []).map((h) => h.trim());
  return { header, rows: rows.slice(0, MAX_ROWS), truncated: rows.length > MAX_ROWS };
}

const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** Best guess of which column feeds each field, by name. { field: columnIndex | -1 } */
export function guessMapping(target, header) {
  const t = TARGETS[target];
  const cols = header.map(norm);
  const used = new Set();
  const out = {};
  // Exact names first for every field, then "contains", so "Unit Price" goes to price, not to unit.
  for (const f of t.fields) {
    const idx = cols.findIndex((c, i) => !used.has(i) && (c === norm(f.key) || f.aliases.includes(c)));
    if (idx !== -1) used.add(idx);
    out[f.key] = idx;
  }
  for (const f of t.fields) {
    if (out[f.key] !== -1) continue;
    const idx = cols.findIndex((c, i) => !used.has(i) && f.aliases.some((a) => c.includes(a)));
    if (idx !== -1) used.add(idx);
    out[f.key] = idx;
  }
  return Object.fromEntries(t.fields.map((f) => [f.key, out[f.key]]));
}

/** Turn rows into ERP inputs with a mapping. Returns [{ row, input } | { row, error }]. */
export function buildRecords(target, header, rows, mapping) {
  const t = TARGETS[target];
  const missing = t.fields.filter((f) => f.required && !(Number.isInteger(mapping[f.key]) && mapping[f.key] >= 0 && mapping[f.key] < header.length));
  if (missing.length) throw new Error(`Pick a column for: ${missing.map((f) => f.label).join(', ')}.`);
  return rows.map((cells, i) => {
    const row = i + 2; // spreadsheet row number: the header is row 1
    const input = {};
    for (const f of t.fields) {
      const idx = mapping[f.key];
      if (!(Number.isInteger(idx) && idx >= 0)) continue;
      const raw = String(cells[idx] ?? '').trim();
      if (raw === '') {
        if (f.required) return { row, error: `${f.label} is empty.` };
        continue;
      }
      if (f.number) {
        const n = Number(raw.replace(/[$,\s]/g, ''));
        if (!Number.isFinite(n)) return { row, error: `${f.label} "${raw.slice(0, 40)}" is not a number.` };
        input[f.key] = n;
      } else if (f.lines) input[f.key] = raw.split(/\s*\|\s*|\n/).filter(Boolean);
      else input[f.key] = raw;
    }
    return { row, input };
  });
}

// A stock count that already matches is not an error for an import: nothing needs to change.
const unchanged = (err) => /^Nothing to adjust/.test(String(err && err.message));

const ctxFor = (file, row) => ({ actor: 'owner-portal', role: 'owner', reason: `Imported from ${String(file).slice(0, 120)}, row ${row}`, endpoint: 'owner portal import' });

/** Play every record against a copy of today's data. Changes nothing. */
export function dryRun(erp, store, target, records, file) {
  const scratch = createErp({ config: erp.config, store: openStore({ file: null, seed: () => structuredClone(store.read()) }) });
  const results = [];
  for (const r of records) {
    if (r.error) {
      results.push({ row: r.row, ok: false, error: r.error });
      continue;
    }
    try {
      scratch.write(TARGETS[target].op, r.input, ctxFor(file, r.row));
      results.push({ row: r.row, ok: true });
    } catch (err) {
      if (unchanged(err)) results.push({ row: r.row, ok: true, unchanged: true });
      else results.push({ row: r.row, ok: false, error: String(err.message || err).slice(0, 300) });
    }
  }
  return { ok: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results };
}

/** Write the good records, one transaction each, yielding to the server between batches. */
export async function applyImport(erp, target, records, file, { batch = 50, onProgress = () => {} } = {}) {
  let ok = 0;
  let failed = 0;
  const errors = [];
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    if (r.error) {
      failed++;
      if (errors.length < 50) errors.push({ row: r.row, error: r.error });
    } else {
      try {
        erp.write(TARGETS[target].op, r.input, ctxFor(file, r.row));
        ok++;
      } catch (err) {
        if (unchanged(err)) ok++;
        else {
          failed++;
          if (errors.length < 50) errors.push({ row: r.row, error: String(err.message || err).slice(0, 300) });
        }
      }
    }
    if ((i + 1) % batch === 0) {
      onProgress(i + 1);
      await new Promise((resolve) => setImmediate(resolve)); // let other requests in
    }
  }
  return { ok, failed, errors };
}
