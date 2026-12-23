// The demo plant's starting data. It is made through the ERP's own writes (as the "seed" user),
// so every stock row has its moves and every record passed the same rules as real work.
// Dates are relative to today, so the demo always has something late.
import { createErp, emptyDb } from './erp.mjs';
import { openStore } from './store.mjs';

const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

export function buildSeed(config, { now = () => new Date() } = {}) {
  const store = openStore({ seed: emptyDb });
  const erp = createErp({ config, store, now });
  const today = erp.today();
  const ctx = { actor: 'seed', role: 'owner', reason: 'Starting data for the demo plant' };
  const w = (op, input) => erp.write(op, input, ctx);
  const on = config.modules;

  for (const it of [
    { sku: 'AL6061-BAR-1.0', name: 'Aluminum 6061-T6 round bar, 1 in dia (12 ft bars)', type: 'raw', uom: 'in', cost: 0.35, reorderPoint: 600, leadDays: 5 },
    { sku: 'STL4140-BAR-1.5', name: 'Steel 4140 round bar, 1.5 in dia (12 ft bars)', type: 'raw', uom: 'in', cost: 0.62, reorderPoint: 400, leadDays: 5 },
    { sku: 'SCREW-10-32', name: 'Socket head cap screw, 10-32 x 1/2 in', type: 'part', uom: 'ea', cost: 0.09, reorderPoint: 200, leadDays: 3 },
    { sku: 'AERO-BRKT-100', name: 'Aerospace mounting bracket, 6061-T6', type: 'finished', uom: 'ea', price: 42 },
    { sku: 'AERO-PIN-200', name: 'Aerospace clevis pin, 4140', type: 'finished', uom: 'ea', price: 18.75 },
    { sku: 'SHAFT-300', name: 'Drive shaft, 4140', type: 'finished', uom: 'ea', price: 64 }
  ])
    w('createItem', it);

  for (const [sku, lines] of [
    ['AERO-BRKT-100', [{ sku: 'AL6061-BAR-1.0', qty: 4 }, { sku: 'SCREW-10-32', qty: 2 }]],
    ['AERO-PIN-200', [{ sku: 'STL4140-BAR-1.5', qty: 3 }]],
    ['SHAFT-300', [{ sku: 'STL4140-BAR-1.5', qty: 10 }]]
  ]) {
    w('saveBom', { sku, rev: 'A', lines });
    w('activateBom', { sku, rev: 'A' });
  }

  if (on.production) {
    w('setRouting', { sku: 'AERO-BRKT-100', steps: [{ step: 10, workCenter: 'SAW', description: 'Cut bar to 4 in blanks' }, { step: 20, workCenter: 'MILL', description: 'Mill bracket, 2 ops' }, { step: 30, workCenter: 'DEBURR' }, { step: 40, workCenter: 'INSPECT', description: 'First article and final inspection' }] });
    w('setRouting', { sku: 'AERO-PIN-200', steps: [{ step: 10, workCenter: 'SAW', description: 'Cut bar to 3 in blanks' }, { step: 20, workCenter: 'LATHE', description: 'Turn pin and cross-drill' }, { step: 30, workCenter: 'INSPECT' }] });
    w('setRouting', { sku: 'SHAFT-300', steps: [{ step: 10, workCenter: 'SAW' }, { step: 20, workCenter: 'LATHE' }, { step: 30, workCenter: 'DEBURR', optional: true }] });
  }

  // Opening counts. The older heat lots are already through inspection and on the bar rack.
  for (const c of [
    { sku: 'AL6061-BAR-1.0', location: 'BAR-RACK', lot: 'H-24117', countTo: 360 },
    { sku: 'AL6061-BAR-1.0', location: 'BAR-RACK', lot: 'H-24203', countTo: 288 },
    { sku: 'STL4140-BAR-1.5', location: 'BAR-RACK', lot: 'H-88120', countTo: 432 },
    { sku: 'SCREW-10-32', location: 'BIN-A', countTo: 400 },
    { sku: 'AERO-BRKT-100', location: 'FG-01', lot: 'WO-2990', countTo: 10 },
    { sku: 'SHAFT-300', location: 'FG-01', countTo: 15 }
  ])
    w('adjustStock', c);

  if (on.purchasing) {
    w('createSupplier', { code: 'METALS', name: 'Example Metals Supply', leadDays: 5 });
    w('createSupplier', { code: 'FASTENERS', name: 'Example Fastener Depot', leadDays: 3 });
    w('createPurchaseOrder', { supplier: 'METALS', expected: addDays(today, -2), send: true, lines: [{ sku: 'AL6061-BAR-1.0', qty: 10, uom: 'bar', price: 50.4 }, { sku: 'STL4140-BAR-1.5', qty: 6, uom: 'bar', price: 89.28 }] });
    w('createPurchaseOrder', { supplier: 'FASTENERS', expected: addDays(today, 10), send: true, lines: [{ sku: 'SCREW-10-32', qty: 5, uom: 'box', price: 9 }] });
  }
  if (on.production) w('createWorkOrder', { sku: 'AERO-BRKT-100', qty: 50, due: addDays(today, -1), release: true });
  if (on.sales) {
    w('createCustomer', { code: 'AEROCO', name: 'Example Aerospace Co.', shipTo: ['Receiving dock 2', '100 Example Way', 'Dayton, OH 45400'], terms: 'NET30', taxExempt: true });
    w('createCustomer', { code: 'INDCO', name: 'Example Industrial LLC', shipTo: ['200 Sample St', 'Columbus, OH 43200'], terms: 'NET30', taxExempt: true });
    w('createSalesOrder', { customer: 'AEROCO', due: today, poRef: 'AC-7710', lines: [{ sku: 'AERO-BRKT-100', qty: 10 }] });
    w('createSalesOrder', { customer: 'INDCO', due: addDays(today, -1), poRef: 'IN-4410', lines: [{ sku: 'SHAFT-300', qty: 12 }] });
  }
  return store.read();
}
