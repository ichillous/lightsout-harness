// Reads and checks erp.config.json. The app refuses to start on a bad config and names the bad key.
import fs from 'node:fs';

export const MODULES = ['purchasing', 'receiving', 'production', 'sales', 'shipping', 'labels', 'invoices'];
/** A module that needs another one on. */
const NEEDS = { receiving: 'purchasing', shipping: 'sales', invoices: 'shipping' };
const TOP = ['plant', 'modules', 'units', 'inventory', 'receiving', 'production', 'shipping', 'labels', 'invoices', 'roles'];
const LOCATION_TYPES = ['receiving', 'storage', 'wip', 'finished', 'shipping', 'hold'];
/** Writes the ops agent may never get (blueprint: no invoices, no item deletes, no role changes). */
const OPS_FORBIDDEN = ['invoices.create', 'invoices.post', 'invoices.void', 'invoices.pay', 'roles.write'];

export class ConfigError extends Error {}

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const isStrList = (v) => Array.isArray(v) && v.every((s) => typeof s === 'string' && s.trim());

/** Guess a location's type from its code: RECV, QA-HOLD, WIP, FG-01, SHIP; anything else is storage. */
export function locationType(code) {
  const c = code.toUpperCase();
  if (c.startsWith('RECV')) return 'receiving';
  if (c.includes('HOLD')) return 'hold';
  if (c.startsWith('WIP')) return 'wip';
  if (c.startsWith('FG')) return 'finished';
  if (c.startsWith('SHIP')) return 'shipping';
  return 'storage';
}

/** Does a role pattern ("*", "items.*", "*.read", "labels.print") allow a permission? */
export function allows(patterns, perm) {
  return (patterns || []).some((p) => p === '*' || p === perm || (p.endsWith('.*') && perm.startsWith(p.slice(0, -1))) || (p.startsWith('*.') && perm.endsWith(p.slice(1))));
}

/** Glob with * only, any case: "AL*" matches "AL6061-BAR-1.0". */
export function matches(patterns, sku) {
  return (patterns || []).some((p) => new RegExp(`^${p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`, 'i').test(sku));
}

/** Check a parsed config. Returns { config, problems }; config has every default filled in. */
export function validateConfig(raw) {
  const problems = [];
  const bad = (key, msg) => problems.push(`${key} ${msg}`);
  if (!isObj(raw)) return { config: null, problems: ['the file must hold one JSON object'] };
  for (const k of Object.keys(raw)) if (!TOP.includes(k)) bad(k, `is not a setting (settings: ${TOP.join(', ')})`);

  const plant = { name: 'Plant', timezone: 'UTC', currency: 'USD', ...(isObj(raw.plant) ? raw.plant : {}) };
  if (raw.plant !== undefined && !isObj(raw.plant)) bad('plant', 'must be an object');
  if (typeof plant.name !== 'string' || !plant.name.trim()) bad('plant.name', 'must be a name');
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: plant.timezone });
  } catch {
    bad('plant.timezone', `"${plant.timezone}" is not a time zone (like America/New_York)`);
  }
  if (!/^[A-Z]{3}$/.test(String(plant.currency))) bad('plant.currency', 'must be a 3-letter code like USD');

  const modules = {};
  if (raw.modules !== undefined && !isObj(raw.modules)) bad('modules', 'must be an object');
  for (const [k, v] of Object.entries(isObj(raw.modules) ? raw.modules : {})) {
    if (!MODULES.includes(k)) bad(`modules.${k}`, `is not a module (modules: ${MODULES.join(', ')})`);
    else if (typeof v !== 'boolean') bad(`modules.${k}`, 'must be true or false');
  }
  for (const m of MODULES) modules[m] = isObj(raw.modules) && raw.modules[m] === true;
  for (const [m, need] of Object.entries(NEEDS)) if (modules[m] && !modules[need]) bad(`modules.${m}`, `needs modules.${need} on too`);

  const units = { base: ['ea'], conversions: [], ...(isObj(raw.units) ? raw.units : {}) };
  if (!isStrList(units.base) || !units.base.length) bad('units.base', 'must list unit names like ["ea", "in"]');
  if (!Array.isArray(units.conversions)) bad('units.conversions', 'must be a list');
  else
    units.conversions.forEach((c, i) => {
      if (!isObj(c) || typeof c.from !== 'string' || typeof c.to !== 'string') bad(`units.conversions[${i}]`, 'needs "from" and "to"');
      else if (!(typeof c.factor === 'number' && c.factor > 0)) bad(`units.conversions[${i}].factor`, 'must be a number above 0');
    });

  const inv = { allowNegative: false, costing: 'average', ...(isObj(raw.inventory) ? raw.inventory : {}) };
  inv.tracking = { lot: [], serial: [], ...(isObj(inv.tracking) ? inv.tracking : {}) };
  if (typeof inv.allowNegative !== 'boolean') bad('inventory.allowNegative', 'must be true or false');
  for (const k of ['lot', 'serial']) if (!isStrList(inv.tracking[k])) bad(`inventory.tracking.${k}`, 'must be a list of SKU patterns like "AL*"');
  if (!['average', 'fifo', 'standard'].includes(inv.costing)) bad('inventory.costing', 'must be average, fifo or standard');
  const rawLocs = inv.locations === undefined ? ['RECV', 'STOCK', 'SHIP'] : inv.locations;
  const locations = [];
  if (!Array.isArray(rawLocs) || !rawLocs.length) bad('inventory.locations', 'must list the locations');
  else
    rawLocs.forEach((l, i) => {
      const loc = typeof l === 'string' ? { code: l } : isObj(l) ? { ...l } : null;
      if (!loc || typeof loc.code !== 'string' || !/^[A-Z0-9][A-Z0-9_-]{0,31}$/.test(loc.code)) return bad(`inventory.locations[${i}]`, 'needs an upper-case code like "RACK-A"');
      loc.type = loc.type || locationType(loc.code);
      if (!LOCATION_TYPES.includes(loc.type)) return bad(`inventory.locations[${i}].type`, `must be one of: ${LOCATION_TYPES.join(', ')}`);
      loc.pickable = loc.pickable ?? ['storage', 'finished'].includes(loc.type);
      if (locations.some((x) => x.code === loc.code)) return bad(`inventory.locations[${i}]`, `repeats ${loc.code}`);
      locations.push(loc);
    });
  inv.locations = locations;
  if (locations.length && !locations.some((l) => l.type === 'receiving')) bad('inventory.locations', 'needs a receiving location (like RECV)');

  const receiving = { overReceiptTolerancePct: 0, inspect: [], ...(isObj(raw.receiving) ? raw.receiving : {}) };
  if (!(typeof receiving.overReceiptTolerancePct === 'number' && receiving.overReceiptTolerancePct >= 0 && receiving.overReceiptTolerancePct <= 100)) bad('receiving.overReceiptTolerancePct', 'must be 0 to 100');
  if (!isStrList(receiving.inspect)) bad('receiving.inspect', 'must be a list of SKU patterns');
  else if (receiving.inspect.length && locations.length && !locations.some((l) => l.type === 'hold')) bad('receiving.inspect', 'needs a hold location (like QA-HOLD)');

  const production = { backflush: true, routing: true, workCenters: [], ...(isObj(raw.production) ? raw.production : {}) };
  for (const k of ['backflush', 'routing']) if (typeof production[k] !== 'boolean') bad(`production.${k}`, 'must be true or false');
  if (!isStrList(production.workCenters)) bad('production.workCenters', 'must be a list of names');

  const shipping = { carriers: [], ...(isObj(raw.shipping) ? raw.shipping : {}) };
  if (!isStrList(shipping.carriers)) bad('shipping.carriers', 'must be a list like ["UPS"]');

  const labels = { format: 'zpl', dpi: 203, size: '4x6', barcode: 'code128', gs1: false, printers: [], ...(isObj(raw.labels) ? raw.labels : {}) };
  if (!['zpl', 'pdf'].includes(labels.format)) bad('labels.format', 'must be zpl or pdf');
  if (![203, 300, 600].includes(labels.dpi)) bad('labels.dpi', 'must be 203, 300 or 600');
  if (!/^\d+(\.\d+)?x\d+(\.\d+)?$/.test(String(labels.size))) bad('labels.size', 'must be inches like "4x6"');
  if (!['code128', 'qr', 'datamatrix'].includes(labels.barcode)) bad('labels.barcode', 'must be code128, qr or datamatrix');
  if (typeof labels.gs1 !== 'boolean') bad('labels.gs1', 'must be true or false');
  if (!isStrList(labels.printers)) bad('labels.printers', 'must be a list of printer names');

  const invoices = { terms: 'NET30', taxRatePct: 0, numbering: 'INV-{yyyy}-{seq}', ...(isObj(raw.invoices) ? raw.invoices : {}) };
  if (!/^(NET\d{1,3}|COD|DUE_ON_RECEIPT)$/.test(String(invoices.terms))) bad('invoices.terms', 'must be like NET30, COD or DUE_ON_RECEIPT');
  if (!(typeof invoices.taxRatePct === 'number' && invoices.taxRatePct >= 0 && invoices.taxRatePct <= 30)) bad('invoices.taxRatePct', 'must be 0 to 30');
  if (typeof invoices.numbering !== 'string' || !invoices.numbering.includes('{seq}')) bad('invoices.numbering', 'must contain {seq}');

  const roles = isObj(raw.roles) ? raw.roles : { owner: ['*'], 'ops-agent': ['*.read', 'receiving.receive', 'production.*', 'sales.create', 'shipping.ship', 'labels.print'] };
  if (raw.roles !== undefined && !isObj(raw.roles)) bad('roles', 'must be an object');
  for (const [r, list] of Object.entries(roles)) if (!isStrList(list)) bad(`roles.${r}`, 'must be a list of permissions');
  if (!roles.owner) bad('roles.owner', 'is required');
  if (!roles['ops-agent']) bad('roles.ops-agent', 'is required (the role Claude uses over MCP)');
  else if (isStrList(roles['ops-agent'])) {
    const leak = OPS_FORBIDDEN.filter((p) => allows(roles['ops-agent'], p));
    if (leak.length) bad('roles.ops-agent', `may not include ${leak.join(', ')}`);
  }

  const config = { plant, modules, units, inventory: inv, receiving, production, shipping, labels, invoices, roles };
  return { config: problems.length ? null : config, problems };
}

/** Load erp.config.json. Throws ConfigError with every bad key named. */
export function loadConfig(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    throw new ConfigError(`Can't read the plant config at ${file}.`);
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new ConfigError(`The plant config ${file} is not valid JSON: ${err.message}`);
  }
  const { config, problems } = validateConfig(raw);
  if (problems.length) throw new ConfigError(`The plant config has problems: ${problems.join('; ')}.`);
  return config;
}
