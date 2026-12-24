// The owner portal at /portal: the plant owner's one touch point. Sign in, then hook up the outside world:
// API keys (Connections), label printers and scanners (Devices), the shop network (Network), EDI partners,
// and old data from spreadsheets or screenshots (Import). Activity shows the portal's audit log.
//
// Security, in short:
// - The owner password is set once from a terminal (`npm run owner-password`), never from the web.
//   It is hashed with scrypt. Sign-in is rate limited per address (5 tries in 15 minutes).
// - Sessions are random 256-bit ids in an HttpOnly, SameSite=Strict cookie scoped to /portal
//   (Secure when the request came over https). Every form carries a CSRF token.
// - API keys are encrypted at rest (AES-256-GCM, see vault.mjs) and shown back only as their last 4.
// - The audit log records every change with no secret values. Nothing here logs a secret.
// - The ERP's API and the MCP ops server never see portal settings: only connectionStatus() (yes/no
//   per hookup) leaves this file.
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { hashPassword, verifyPassword, loadKey, seal, open, randomToken, sameToken, writePrivate, MIN_PASSWORD } from './vault.mjs';
import { TARGETS, parseCsv, guessMapping, buildRecords, dryRun, applyImport, MAX_ROWS } from './importer.mjs';
import { zpl } from './labels.mjs';
import * as ui from './portal-ui.mjs';

const APP_DIR = path.dirname(fileURLToPath(import.meta.url));
const SESSION_IDLE_MS = 2 * 3600_000;
const SESSION_MAX_MS = 12 * 3600_000;
const LOCK_AFTER = 5;
const LOCK_WINDOW_MS = 15 * 60_000;
const FORM_MAX = 64 * 1024;
const UPLOAD_MAX = 10 * 1024 * 1024;
const AUDIT_KEEP = 5000;

/** What the owner can hook up. Secret fields are encrypted and shown only as their last 4. */
export const PROVIDERS = {
  ups: { label: 'UPS', group: 'Shipping', help: 'From developer.ups.com, under My Apps: the app\'s client ID and secret, and your UPS shipper account number.', fields: [{ key: 'clientId', label: 'Client ID', secret: true, required: true }, { key: 'clientSecret', label: 'Client secret', secret: true, required: true }, { key: 'accountNumber', label: 'Shipper account number', secret: true, required: true }] },
  fedex: { label: 'FedEx', group: 'Shipping', help: 'From developer.fedex.com: the project\'s API key and secret key, and your FedEx account number.', fields: [{ key: 'apiKey', label: 'API key', secret: true, required: true }, { key: 'secretKey', label: 'Secret key', secret: true, required: true }, { key: 'accountNumber', label: 'Account number', secret: true, required: true }] },
  email: { label: 'Email (SMTP)', group: 'Email', help: 'For sending invoices and purchase orders. Your email provider lists these as SMTP settings.', fields: [{ key: 'host', label: 'SMTP server', required: true, placeholder: 'smtp.example.com' }, { key: 'port', label: 'Port', required: true, placeholder: '587' }, { key: 'username', label: 'User name' }, { key: 'password', label: 'Password', secret: true, required: true }, { key: 'from', label: 'Send from (email address)', required: true }] },
  accounting: { label: 'Accounting', group: 'Accounting', help: 'Where posted invoices go. Make an API key or app token in your accounting system.', fields: [{ key: 'system', label: 'System', required: true, options: ['QuickBooks Online', 'Xero', 'Other'] }, { key: 'apiKey', label: 'API key or token', secret: true, required: true }] }
};
export const EDI_QUALIFIERS = { '01': 'DUNS number', '08': 'UCC EDI communications ID', '12': 'Phone number', '14': 'DUNS plus suffix', ZZ: 'Mutually defined' };
export const EDI_TRANSPORTS = ['AS2', 'SFTP', 'VAN', 'Email'];
const IMAGE_TYPES = { png: [0x89, 0x50, 0x4e, 0x47], jpg: [0xff, 0xd8, 0xff], webp: [0x52, 0x49, 0x46, 0x46] };

const emptyState = () => ({ version: 1, owner: null, connections: {}, printers: [], edi: [], imports: [], screenshots: [], network: {}, audit: [], seq: 0 });

class PortalError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/**
 * Make the portal. dataDir: where portal.json, the key file, uploads and test prints live
 * (null keeps everything in memory, for tests; give uploadDir then). erp/store: the running ERP.
 */
export function createPortal({ dataDir = null, uploadDir = null, env = process.env, erp, store, now = () => new Date(), log = () => {}, opsServer = path.join(APP_DIR, '..', 'ops', 'mcp', 'server.mjs'), secureCookies = env.ERP_SECURE_COOKIES === '1', importBatch = 50 } = {}) {
  const file = dataDir ? path.join(dataDir, 'portal.json') : null;
  const filesDir = dataDir || uploadDir || path.join(os.tmpdir(), `erp-portal-${process.pid}`);
  const { key } = loadKey({ env, keyFile: dataDir ? path.join(dataDir, 'portal.key') : null });
  let memory = emptyState();
  const sessions = new Map();
  const failures = new Map();
  const jobs = new Map();
  let address = { url: null, host: null, port: null, token: false };

  // ------------------------------------------------------------ state (read from disk each time, so the
  // terminal password tool and the running app never overwrite each other)
  function read() {
    if (!file) return memory;
    try {
      return { ...emptyState(), ...JSON.parse(fs.readFileSync(file, 'utf8')) };
    } catch (err) {
      if (err.code === 'ENOENT') return emptyState();
      throw new Error(`The portal settings file ${file} is damaged: ${err.message}`);
    }
  }
  function save(fn) {
    const s = structuredClone(read());
    const out = fn(s);
    if (file) writePrivate(file, JSON.stringify(s, null, 2) + '\n');
    else memory = s;
    return out;
  }
  function audit(s, action, summary) {
    s.seq = (s.seq || 0) + 1;
    s.audit.push({ id: `P-${s.seq}`, at: now().toISOString(), actor: 'owner', action, summary: String(summary).slice(0, 300) });
    if (s.audit.length > AUDIT_KEEP) s.audit.splice(0, s.audit.length - AUDIT_KEEP);
  }

  // ------------------------------------------------------------ what the rest of the app may ask
  const connectionDone = (provider) => {
    const c = read().connections[provider];
    const def = PROVIDERS[provider];
    return !!(c && def && def.fields.filter((f) => f.required).every((f) => (f.secret ? c.secrets && c.secrets[f.key] : c.values && c.values[f.key])));
  };
  const secretFor = (provider, field) => {
    const c = read().connections[provider];
    const box = c && c.secrets && c.secrets[field];
    return box ? open(key, box) : null;
  };
  /** Yes/no per hookup and counts. No keys, no addresses, no names of systems. Safe for the API and MCP. */
  function connectionStatus() {
    const s = read();
    const yes = (b) => (b ? 'hooked up' : 'not hooked up');
    const printers = Object.fromEntries((erp ? erp.config.labels.printers : []).map((p) => [p, yes(s.printers.some((x) => x.name === p))]));
    return {
      carriers: { UPS: yes(connectionDone('ups')), FedEx: yes(connectionDone('fedex')) },
      email: yes(connectionDone('email')),
      accounting: yes(connectionDone('accounting')),
      printers,
      ediPartners: { total: s.edi.length, certified: s.edi.filter((p) => p.status === 'certified').length },
      ownerPortal: s.owner ? 'owner password set' : 'no owner password yet',
      note: 'Hookups are made by the owner in the owner portal (/portal). This shows only whether each one is done.'
    };
  }
  const hasOwner = () => !!read().owner;
  async function setOwnerPassword(password) {
    const hash = await hashPassword(password);
    save((s) => {
      const first = !s.owner;
      s.owner = { hash, setAt: now().toISOString() };
      audit(s, first ? 'owner.password.set' : 'owner.password.change', first ? 'Owner password set from the terminal.' : 'Owner password changed from the terminal.');
    });
    sessions.clear(); // a new password signs everyone out (other processes: sessions carry the password's date)
  }

  // ------------------------------------------------------------ HTTP helpers
  const isHttps = (req) => !!(req.socket && req.socket.encrypted) || secureCookies;
  const cookieAttrs = (req, maxAge) => `Path=/portal; HttpOnly; SameSite=Strict${isHttps(req) ? '; Secure' : ''}${maxAge !== undefined ? `; Max-Age=${maxAge}` : ''}`;
  function cookies(req) {
    const out = {};
    for (const part of String(req.headers.cookie || '').split(';')) {
      const i = part.indexOf('=');
      if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
    }
    return out;
  }
  function session(req) {
    const id = cookies(req).erp_portal;
    if (!id) return null;
    const s = sessions.get(id);
    const t = Date.now();
    const owner = read().owner;
    if (!s || !owner || s.ownerSetAt !== owner.setAt || t - s.seen > SESSION_IDLE_MS || t - s.created > SESSION_MAX_MS) {
      if (s) sessions.delete(id);
      return null;
    }
    s.seen = t;
    return s;
  }
  const headers = (nonce, extra = {}) => ({
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; img-src 'self' data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
    ...extra
  });
  function html(res, status, render, extraHeaders = {}) {
    const nonce = randomToken(16);
    res.writeHead(status, headers(nonce, extraHeaders));
    res.end(render(nonce));
  }
  function redirect(res, to, extra = {}) {
    res.writeHead(303, { Location: to, 'Cache-Control': 'no-store', ...extra });
    res.end();
  }
  function readRaw(req, limit) {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > limit) {
          reject(new PortalError(413, `That is too big (${Math.round(limit / 1024 / 1024) || 1} MB at most).`));
          req.destroy();
        } else chunks.push(c);
      });
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', reject);
    });
  }
  async function readForm(req) {
    const type = String(req.headers['content-type'] || '');
    if (type.startsWith('multipart/form-data')) return parseMultipart(await readRaw(req, UPLOAD_MAX), type);
    const body = (await readRaw(req, FORM_MAX)).toString('utf8');
    return { fields: Object.fromEntries(new URLSearchParams(body)), files: [] };
  }
  /** Same-origin check on top of the CSRF token: a browser sends Origin on POST. */
  function sameOrigin(req) {
    const origin = req.headers.origin;
    if (!origin || origin === 'null') return origin !== 'null';
    try {
      return new URL(origin).host === req.headers.host;
    } catch {
      return false;
    }
  }

  // ------------------------------------------------------------ sign-in rate limit
  const ipOf = (req) => String((req.socket && req.socket.remoteAddress) || 'unknown');
  function locked(ip) {
    const f = failures.get(ip);
    if (!f) return 0;
    const t = Date.now();
    f.times = f.times.filter((x) => t - x < LOCK_WINDOW_MS);
    if (f.times.length >= LOCK_AFTER) return Math.ceil((f.times[0] + LOCK_WINDOW_MS - t) / 60000);
    return 0;
  }
  function failed(ip) {
    if (failures.size > 10000) for (const [k, v] of failures) if (!v.times.some((x) => Date.now() - x < LOCK_WINDOW_MS)) failures.delete(k);
    const f = failures.get(ip) || { times: [] };
    f.times.push(Date.now());
    failures.set(ip, f);
  }

  // ------------------------------------------------------------ actions
  const view = () => {
    const s = read();
    return {
      plant: erp ? erp.config.plant.name : 'Plant',
      configPrinters: erp ? erp.config.labels.printers : [],
      carriersInConfig: erp ? erp.config.shipping.carriers : [],
      connections: Object.fromEntries(Object.keys(PROVIDERS).map((p) => {
        const c = s.connections[p];
        return [p, { done: connectionDone(p), savedAt: c ? c.savedAt : null, values: c ? c.values || {} : {}, last4: c ? Object.fromEntries(Object.entries(c.secrets || {}).map(([k, v]) => [k, v.last4 || ''])) : {} }];
      })),
      printers: s.printers,
      edi: s.edi,
      imports: s.imports.slice(-20).reverse(),
      screenshots: s.screenshots.slice(-20).reverse(),
      network: { ...s.network, address, lan: lanAddresses() },
      audit: s.audit.slice(-200).reverse(),
      status: connectionStatus(),
      liveCarrierCalls: env.ERP_CARRIER_LIVE === '1'
    };
  };

  const clean = (v, max = 200) => String(v ?? '').trim().slice(0, max);

  function saveConnection(f) {
    const provider = clean(f.provider, 20);
    const def = PROVIDERS[provider];
    if (!def) throw new PortalError(400, 'Pick a connection to save.');
    const changed = [];
    save((s) => {
      const c = s.connections[provider] || { values: {}, secrets: {} };
      for (const field of def.fields) {
        const v = clean(f[field.key], 500);
        if (!v) continue; // empty: keep what is saved
        if (field.options && !field.options.includes(v)) throw new PortalError(400, `${field.label} must be one of: ${field.options.join(', ')}.`);
        if (field.key === 'port' && !(/^\d{1,5}$/.test(v) && Number(v) > 0 && Number(v) < 65536)) throw new PortalError(400, 'Port must be a number from 1 to 65535.');
        if (field.secret) c.secrets[field.key] = seal(key, v);
        else c.values[field.key] = v;
        changed.push(field.label);
      }
      if (!changed.length) throw new PortalError(400, 'Nothing to save: fill in at least one field.');
      c.savedAt = now().toISOString();
      s.connections[provider] = c;
      audit(s, 'connection.save', `${def.label}: saved ${changed.join(', ')} (values not logged).`);
    });
    return `${def.label} saved.${connectionDone(provider) ? ' It is hooked up.' : ' Fill in the rest to finish hooking it up.'}`;
  }

  function removeConnection(f) {
    const provider = clean(f.provider, 20);
    const def = PROVIDERS[provider];
    if (!def) throw new PortalError(400, 'Unknown connection.');
    save((s) => {
      delete s.connections[provider];
      audit(s, 'connection.remove', `${def.label}: removed.`);
    });
    return `${def.label} removed. Its keys are deleted from this computer.`;
  }

  const HOST_RE = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}|[A-Za-z0-9](?:[A-Za-z0-9-]{0,62}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,62}[A-Za-z0-9])?)*)$/;
  function savePrinter(f) {
    const name = clean(f.name, 40);
    const host = clean(f.host, 253);
    const port = Number(clean(f.port, 5) || 9100);
    const format = clean(f.format, 3) || 'zpl';
    if (!/^[\w -]{1,40}$/.test(name)) throw new PortalError(400, 'Name the printer (letters, numbers, spaces, - or _).');
    if (!HOST_RE.test(host)) throw new PortalError(400, 'Printer address must be an IP address like 192.168.1.50 or a host name.');
    if (!(Number.isInteger(port) && port > 0 && port < 65536)) throw new PortalError(400, 'Port must be a number from 1 to 65535 (Zebra printers use 9100).');
    if (!['zpl', 'pdf'].includes(format)) throw new PortalError(400, 'Format must be ZPL or PDF.');
    save((s) => {
      const p = { name, host, port, format, savedAt: now().toISOString() };
      const i = s.printers.findIndex((x) => x.name === name);
      if (i >= 0) s.printers[i] = { ...s.printers[i], ...p };
      else s.printers.push(p);
      audit(s, 'printer.save', `Printer "${name}" set to ${host}:${port} (${format.toUpperCase()}).`);
    });
    return `Printer "${name}" saved. Print a test label to check it.`;
  }

  function removePrinter(f) {
    const name = clean(f.name, 40);
    save((s) => {
      if (!s.printers.some((p) => p.name === name)) throw new PortalError(404, `No printer named "${name}".`);
      s.printers = s.printers.filter((p) => p.name !== name);
      audit(s, 'printer.remove', `Printer "${name}" removed.`);
    });
    return `Printer "${name}" removed.`;
  }

  /** Send a small test label. If no printer answers, write the label to a file instead and say where. */
  async function testPrint(f) {
    const name = clean(f.name, 40);
    const p = read().printers.find((x) => x.name === name);
    if (!p) throw new PortalError(404, `No printer named "${name}".`);
    const label = zpl({ title: `TEST ${name}`.toUpperCase(), lines: [erp ? erp.config.plant.name : 'Plant', `Sent ${now().toISOString().slice(0, 16).replace('T', ' ')} UTC`], barcode: 'TEST-123', copies: 1, size: erp ? erp.config.labels.size : '4x6', dpi: erp ? erp.config.labels.dpi : 203 });
    const sent = await new Promise((resolve) => {
      const sock = net.connect({ host: p.host, port: p.port });
      const done = (ok) => {
        sock.destroy();
        resolve(ok);
      };
      sock.setTimeout(2000, () => done(false));
      sock.on('error', () => done(false));
      sock.on('connect', () => sock.end(label, () => done(true)));
    });
    let message;
    let where = null;
    if (sent) message = `Test label sent to "${name}" at ${p.host}:${p.port}. Check that it printed.`;
    else {
      const dir = path.join(filesDir, 'test-prints');
      fs.mkdirSync(dir, { recursive: true });
      where = path.join(dir, `test-${name.replace(/[^\w-]/g, '_')}-${Date.now()}.zpl`);
      fs.writeFileSync(where, label);
      message = `No printer answered at ${p.host}:${p.port}. The test label was saved to ${where} instead. Check the printer is on and on the network, and the address.`;
    }
    save((s) => {
      const x = s.printers.find((y) => y.name === name);
      if (x) x.lastTest = { at: now().toISOString(), ok: sent };
      audit(s, 'printer.test', sent ? `Test label sent to "${name}".` : `Test label for "${name}": no printer answered; saved to a file.`);
    });
    return { message, kind: sent ? 'ok' : 'warn', file: where };
  }

  /** What a keyboard-wedge scanner typed, and what it matches in the ERP. Reads only. */
  function scan(f) {
    const raw = String(f.scan ?? '').replace(/[\r\n]+$/, '').slice(0, 200);
    if (!raw) throw new PortalError(400, 'Click in the box and scan a barcode.');
    const db = store ? store.read() : { items: [], lots: {} };
    const up = raw.trim().toUpperCase();
    const matches = [];
    if (db.items.some((i) => i.sku === up)) matches.push(`item ${up}`);
    if (db.lots && db.lots[raw.trim()]) matches.push(`lot ${raw.trim()}`);
    if (erp && erp.config.inventory.locations.some((l) => l.code === up)) matches.push(`location ${up}`);
    const gs1 = /^(\]C1|\(01\)|01\d{14})/.test(raw) ? 'Looks like a GS1 barcode (it starts with an application identifier).' : null;
    return { raw, length: raw.length, matches, gs1, hidden: /[\x00-\x1f]/.test(raw) };
  }

  /** Start the MCP ops server against this app, list its tools and call connection_status. */
  function checkMcp() {
    return new Promise((resolve) => {
      const result = { at: now().toISOString(), ok: false, tools: 0, appReachable: false, error: null };
      if (!address.url) return resolve({ ...result, error: 'The app address is not known yet.' });
      if (!fs.existsSync(opsServer)) return resolve({ ...result, error: 'The MCP ops server (ops/mcp/server.mjs) is not in this app folder.' });
      const child = spawn(process.execPath, [opsServer], { env: { ...process.env, OPS_ADAPTER: 'http', OPS_API_URL: `${address.url}/api`, OPS_API_TOKEN: env.ERP_API_TOKEN || '' }, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
      let buf = '';
      const finish = (patch) => {
        clearTimeout(timer);
        try {
          child.kill();
        } catch {
          // gone already
        }
        resolve({ ...result, ...patch });
      };
      const timer = setTimeout(() => finish({ error: 'The MCP server did not answer within 8 seconds.' }), 8000);
      const sendMsg = (m) => child.stdin.write(JSON.stringify(m) + '\n');
      child.on('error', () => finish({ error: 'The MCP server could not start.' }));
      child.stdin.on('error', () => {});
      child.stdout.on('data', (d) => {
        buf += d;
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          let msg;
          try {
            msg = JSON.parse(line);
          } catch {
            continue;
          }
          if (msg.id === 1) {
            sendMsg({ jsonrpc: '2.0', method: 'notifications/initialized' });
            sendMsg({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
          } else if (msg.id === 2) {
            result.tools = msg.result && Array.isArray(msg.result.tools) ? msg.result.tools.length : 0;
            sendMsg({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'connection_status', arguments: {} } });
          } else if (msg.id === 3) {
            const ok = !!(msg.result && !msg.result.isError);
            finish({ ok: ok && result.tools > 0, tools: result.tools, appReachable: ok, error: ok ? null : 'The MCP server started but could not reach the app.' });
          }
        }
      });
      sendMsg({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'owner-portal', version: '1' } } });
    });
  }

  function saveEdi(f) {
    const id = clean(f.partnerId, 15).toUpperCase();
    const name = clean(f.name, 80);
    const qualifier = clean(f.qualifier, 2).toUpperCase();
    const transport = clean(f.transport, 10);
    if (!/^[A-Z0-9 -]{2,15}$/.test(id)) throw new PortalError(400, 'Partner ID (ISA ID) is 2 to 15 letters or numbers.');
    if (!name) throw new PortalError(400, 'Give the partner a name.');
    if (!EDI_QUALIFIERS[qualifier]) throw new PortalError(400, `Qualifier must be one of: ${Object.keys(EDI_QUALIFIERS).join(', ')}.`);
    if (!EDI_TRANSPORTS.includes(transport)) throw new PortalError(400, `Transport must be one of: ${EDI_TRANSPORTS.join(', ')}.`);
    save((s) => {
      const p = { partnerId: id, name, qualifier, transport, status: 'needs certification', certifiedAt: null, certifiedBy: null, savedAt: now().toISOString() };
      const i = s.edi.findIndex((x) => x.partnerId === id);
      if (i >= 0) s.edi[i] = p; // a change means testing again
      else s.edi.push(p);
      audit(s, 'edi.save', `EDI partner ${name} (${qualifier}:${id}, ${transport}) saved; needs certification.`);
    });
    return `${name} saved. It stays "needs certification" until you test with the partner and mark it.`;
  }
  function certifyEdi(f) {
    const id = clean(f.partnerId, 15).toUpperCase();
    const by = clean(f.confirmedBy, 80);
    if (by.length < 2) throw new PortalError(400, 'Say who at the partner confirmed the test.');
    let name;
    save((s) => {
      const p = s.edi.find((x) => x.partnerId === id) || (() => {
        throw new PortalError(404, `No EDI partner ${id}.`);
      })();
      p.status = 'certified';
      p.certifiedAt = now().toISOString();
      p.certifiedBy = by;
      name = p.name;
      audit(s, 'edi.certify', `EDI partner ${p.name} marked certified (confirmed by ${by}).`);
    });
    return `${name} marked certified.`;
  }
  function removeEdi(f) {
    const id = clean(f.partnerId, 15).toUpperCase();
    save((s) => {
      const p = s.edi.find((x) => x.partnerId === id);
      if (!p) throw new PortalError(404, `No EDI partner ${id}.`);
      s.edi = s.edi.filter((x) => x.partnerId !== id);
      audit(s, 'edi.remove', `EDI partner ${p.name} removed.`);
    });
    return 'Partner removed.';
  }

  /** A CSV becomes a pending import to map and check; a screenshot is saved and queued for Claude. */
  function upload({ fields, files }) {
    const target = clean(fields.target, 20);
    const f = files.find((x) => x.name === 'file');
    if (!f || !f.data.length) throw new PortalError(400, 'Choose a file to upload.');
    const filename = path.basename(String(f.filename || 'upload')).replace(/[^\w. -]/g, '_').slice(0, 120) || 'upload';
    const ext = (filename.split('.').pop() || '').toLowerCase();
    const kind = Object.entries(IMAGE_TYPES).find(([, magic]) => magic.every((b, i) => f.data[i] === b));
    if (kind) {
      const id = randomToken(9);
      const dir = path.join(filesDir, 'imports', 'screenshots');
      fs.mkdirSync(dir, { recursive: true });
      const out = path.join(dir, `${now().toISOString().slice(0, 10)}-${id}.${kind[0]}`);
      fs.writeFileSync(out, f.data);
      const note = clean(fields.note, 300);
      save((s) => {
        s.screenshots.push({ id, at: now().toISOString(), filename, file: out, target: TARGETS[target] ? target : null, note, status: 'queued for Claude' });
        audit(s, 'import.screenshot', `Screenshot ${filename} saved and queued for Claude to read.`);
      });
      return { kind: 'screenshot', message: `Saved ${filename}. Claude will read it on this computer and turn it into data for you to check. It is in the queue below.` };
    }
    if (!['csv', 'txt', 'tsv'].includes(ext) && !/text|csv/.test(f.type || '')) throw new PortalError(400, 'Upload a CSV file (in Excel: File > Save As > CSV), or a PNG, JPG or WebP screenshot.');
    if (!TARGETS[target]) throw new PortalError(400, 'Pick what the file holds: items, stock or customers.');
    const { header, rows, truncated } = parseCsv(f.data.toString('utf8'));
    if (!header.length || !rows.length) throw new PortalError(400, 'The file has no rows under its header line.');
    const id = randomToken(12);
    jobs.set(id, { id, target, filename, header, rows, truncated, mapping: guessMapping(target, header), check: null, applied: null, at: Date.now() });
    for (const [k, j] of jobs) if (Date.now() - j.at > 6 * 3600_000) jobs.delete(k);
    save((s) => audit(s, 'import.upload', `${filename}: ${rows.length} rows uploaded for ${target}${truncated ? ` (only the first ${MAX_ROWS} kept)` : ''}.`));
    return { kind: 'csv', id };
  }

  function mappingFrom(job, fields) {
    const m = {};
    for (const f of TARGETS[job.target].fields) {
      const v = fields[`map_${f.key}`];
      m[f.key] = v === undefined || v === '' ? -1 : Number(v);
    }
    return m;
  }
  function checkImport(job, fields) {
    job.mapping = mappingFrom(job, fields);
    let records;
    try {
      records = buildRecords(job.target, job.header, job.rows, job.mapping);
    } catch (err) {
      throw new PortalError(400, err.message);
    }
    job.check = { ...dryRun(erp, store, job.target, records, job.filename), mappingKey: JSON.stringify(job.mapping), at: Date.now() };
    save((s) => audit(s, 'import.dry-run', `${job.filename}: dry run for ${job.target}: ${job.check.ok} rows would import, ${job.check.failed} have problems. Nothing changed.`));
  }
  async function apply(job, fields) {
    if (!job.check || job.check.mappingKey !== JSON.stringify(job.mapping)) throw new PortalError(409, 'Run the dry run first (with these columns).');
    if (fields.confirm !== 'yes') throw new PortalError(400, 'Tick the box to confirm the import.');
    if (job.applied || job.running) throw new PortalError(409, 'This file was already imported. Upload it again to import it again.');
    job.running = true;
    try {
      const records = buildRecords(job.target, job.header, job.rows, job.mapping);
      const r = await applyImport(erp, job.target, records, job.filename, { batch: importBatch });
      job.applied = { ...r, at: now().toISOString() };
      save((s) => {
        s.imports.push({ id: job.id, at: job.applied.at, target: job.target, filename: job.filename, ok: r.ok, failed: r.failed });
        audit(s, 'import.apply', `${job.filename}: imported ${r.ok} ${job.target} rows, ${r.failed} skipped. Each row is also in the ERP audit log.`);
      });
    } finally {
      job.running = false;
    }
  }

  function lanAddresses() {
    const out = [];
    for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) if (a.family === 'IPv4' && !a.internal) out.push(a.address);
    return out.slice(0, 8);
  }

  // ------------------------------------------------------------ the router
  const SECTIONS = ['connections', 'devices', 'network', 'edi', 'import', 'activity'];

  async function handle(req, res, url) {
    const p = url.pathname.replace(/\/+$/, '') || '/portal';
    try {
      if (p === '/portal/sign-in') return await signIn(req, res);
      const s = session(req);
      if (!s) {
        if (req.method !== 'GET') return html(res, 403, (n) => ui.message({ nonce: n, title: 'Signed out', text: 'Your session ended. Sign in again.', link: '/portal/sign-in' }));
        return redirect(res, '/portal/sign-in');
      }
      if (req.method === 'POST') {
        if (!sameOrigin(req)) throw new PortalError(403, 'This form came from another site, so it was refused.');
        const form = await readForm(req);
        if (!sameToken(form.fields._csrf, s.csrf)) throw new PortalError(403, 'The form expired or came from somewhere else. Reload the page and try again.');
        return await post(p, req, res, s, form);
      }
      if (req.method !== 'GET') throw new PortalError(405, 'Not allowed.');
      const flash = s.flash;
      s.flash = null;
      const base = { nonce: null, csrf: s.csrf, flash, v: view() };
      if (p === '/portal') return html(res, 200, (nonce) => ui.overview({ ...base, nonce }));
      const job = /^\/portal\/import\/job\/([\w-]+)$/.exec(p);
      if (job) {
        const j = jobs.get(job[1]);
        if (!j) throw new PortalError(404, 'That upload is gone (uploads are kept for 6 hours, and until the app restarts). Upload the file again.');
        return html(res, 200, (nonce) => ui.importJob({ ...base, nonce, job: publicJob(j), targets: TARGETS }));
      }
      const section = p.replace(/^\/portal\//, '');
      if (!SECTIONS.includes(section)) throw new PortalError(404, 'No such page.');
      const extra = { scan: s.lastScan, printResult: s.printResult, targets: TARGETS, providers: PROVIDERS, qualifiers: EDI_QUALIFIERS, transports: EDI_TRANSPORTS };
      s.lastScan = null;
      s.printResult = null;
      return html(res, 200, (nonce) => ui[section]({ ...base, ...extra, nonce }));
    } catch (err) {
      if (err instanceof PortalError) {
        return html(res, err.status, (n) => ui.message({ nonce: n, title: err.status === 403 ? 'Refused' : 'That did not work', text: err.message, link: req.method === 'POST' ? null : '/portal', back: req.method === 'POST' }));
      }
      log(`portal error: ${err && err.message ? err.message : String(err)}`);
      return html(res, 500, (n) => ui.message({ nonce: n, title: 'Something went wrong', text: 'Nothing was changed. Try again; if it keeps happening, restart the app.', link: '/portal' }));
    }
  }

  const publicJob = (j) => ({ id: j.id, target: j.target, filename: j.filename, header: j.header, preview: j.rows.slice(0, 10), rows: j.rows.length, truncated: j.truncated, mapping: j.mapping, check: j.check, applied: j.applied, checkedThisMapping: !!(j.check && j.check.mappingKey === JSON.stringify(j.mapping)) });

  async function post(p, req, res, s, form) {
    const f = form.fields;
    const back = (to, text, kind = 'ok') => {
      s.flash = { kind, text };
      return redirect(res, to);
    };
    try {
      switch (p) {
        case '/portal/sign-out':
          sessions.delete(cookies(req).erp_portal);
          save((st) => audit(st, 'owner.sign-out', 'Signed out.'));
          return redirect(res, '/portal/sign-in', { 'Set-Cookie': `erp_portal=; ${cookieAttrs(req, 0)}` });
        case '/portal/connections/save':
          return back('/portal/connections', saveConnection(f));
        case '/portal/connections/remove':
          return back('/portal/connections', removeConnection(f));
        case '/portal/devices/printer':
          return back('/portal/devices', savePrinter(f));
        case '/portal/devices/printer/remove':
          return back('/portal/devices', removePrinter(f));
        case '/portal/devices/printer/test': {
          const r = await testPrint(f);
          s.printResult = r;
          return back('/portal/devices', r.message, r.kind);
        }
        case '/portal/devices/scan':
          s.lastScan = scan(f);
          return redirect(res, '/portal/devices#scanner');
        case '/portal/network/check-mcp': {
          const r = await checkMcp();
          save((st) => {
            st.network.lastMcpCheck = r;
            audit(st, 'network.mcp-check', r.ok ? `MCP ops server check: OK (${r.tools} tools, app reachable).` : `MCP ops server check failed: ${r.error}`);
          });
          return back('/portal/network', r.ok ? `The MCP ops server answers: ${r.tools} tools, and it reaches the app.` : `MCP check failed: ${r.error}`, r.ok ? 'ok' : 'warn');
        }
        case '/portal/edi/save':
          return back('/portal/edi', saveEdi(f));
        case '/portal/edi/certify':
          return back('/portal/edi', certifyEdi(f));
        case '/portal/edi/remove':
          return back('/portal/edi', removeEdi(f));
        case '/portal/import/upload': {
          const r = upload(form);
          return r.kind === 'csv' ? redirect(res, `/portal/import/job/${r.id}`) : back('/portal/import', r.message);
        }
        default: {
          const m = /^\/portal\/import\/job\/([\w-]+)\/(dry-run|apply)$/.exec(p);
          if (!m) throw new PortalError(404, 'No such action.');
          const job = jobs.get(m[1]);
          if (!job) throw new PortalError(404, 'That upload is gone. Upload the file again.');
          if (m[2] === 'dry-run') {
            checkImport(job, f);
            return back(`/portal/import/job/${job.id}`, `Dry run done: ${job.check.ok} rows can import, ${job.check.failed} have problems. Nothing was changed.`, job.check.failed ? 'warn' : 'ok');
          }
          await apply(job, f);
          return back(`/portal/import/job/${job.id}`, `Imported ${job.applied.ok} rows${job.applied.failed ? `, skipped ${job.applied.failed}` : ''}. The app kept running the whole time.`);
        }
      }
    } catch (err) {
      if (err instanceof PortalError && err.status === 400) {
        const section = (p.match(/^\/portal\/(\w+)/) || [])[1];
        const to = p.startsWith('/portal/import/job/') ? p.replace(/\/(dry-run|apply)$/, '') : SECTIONS.includes(section) ? `/portal/${section}` : '/portal';
        return back(to, err.message, 'bad');
      }
      throw err;
    }
  }

  async function signIn(req, res) {
    const ip = ipOf(req);
    if (!hasOwner()) return html(res, 200, (nonce) => ui.noOwner({ nonce, min: MIN_PASSWORD }));
    if (req.method === 'GET') {
      const pre = randomToken(18);
      return html(res, 200, (nonce) => ui.signIn({ nonce, pre, plant: erp ? erp.config.plant.name : 'Plant', lockedMinutes: locked(ip) }), { 'Set-Cookie': `erp_pre=${pre}; ${cookieAttrs(req, 1800)}` });
    }
    if (req.method !== 'POST') throw new PortalError(405, 'Not allowed.');
    const wait = locked(ip);
    if (wait) return html(res, 429, (nonce) => ui.message({ nonce, title: 'Too many tries', text: `Sign-in is paused for this computer for ${wait} more minute(s) after ${LOCK_AFTER} wrong passwords. Wait, then try again. Forgot it? Set a new one from the terminal: npm run owner-password`, link: '/portal/sign-in' }), { 'Retry-After': String(wait * 60) });
    if (!sameOrigin(req)) throw new PortalError(403, 'This form came from another site, so it was refused.');
    const { fields } = await readForm(req);
    if (!sameToken(fields._pre, cookies(req).erp_pre)) throw new PortalError(403, 'The sign-in form expired. Reload the page and try again.');
    const ok = await verifyPassword(String(fields.password || ''), read().owner.hash);
    if (!ok) {
      failed(ip);
      save((s) => audit(s, 'owner.sign-in.failed', 'Wrong password at sign-in.'));
      const left = LOCK_AFTER - (failures.get(ip) || { times: [] }).times.length;
      const pre = randomToken(18);
      return html(res, 401, (nonce) => ui.signIn({ nonce, pre, plant: erp ? erp.config.plant.name : 'Plant', error: left > 0 ? `That password is not right. ${left} more tr${left === 1 ? 'y' : 'ies'} before sign-in pauses for 15 minutes.` : 'That password is not right.' }), { 'Set-Cookie': `erp_pre=${pre}; ${cookieAttrs(req, 1800)}` });
    }
    failures.delete(ip);
    const id = randomToken(32);
    sessions.set(id, { id, csrf: randomToken(24), created: Date.now(), seen: Date.now(), ownerSetAt: read().owner.setAt, flash: { kind: 'ok', text: 'Signed in.' } });
    save((s) => audit(s, 'owner.sign-in', 'Signed in.'));
    res.writeHead(303, { Location: '/portal', 'Cache-Control': 'no-store', 'Set-Cookie': [`erp_portal=${id}; ${cookieAttrs(req, Math.floor(SESSION_MAX_MS / 1000))}`, `erp_pre=; ${cookieAttrs(req, 0)}`] });
    return res.end();
  }

  return {
    handle,
    connectionStatus,
    connectionDone,
    secretFor,
    hasOwner,
    setOwnerPassword,
    setAddress: (a) => (address = { ...address, ...a }),
    read: () => structuredClone(read()),
    file
  };
}

// ------------------------------------------------------------ multipart/form-data (zero dependencies)
export function parseMultipart(buf, contentType) {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
  if (!m) throw new PortalError(400, 'The upload was not readable.');
  const boundary = Buffer.from(`--${m[1] || m[2]}`);
  const fields = {};
  const files = [];
  let pos = buf.indexOf(boundary);
  let parts = 0;
  while (pos !== -1 && parts++ < 50) {
    pos += boundary.length;
    if (buf[pos] === 0x2d && buf[pos + 1] === 0x2d) break; // closing --
    if (buf[pos] === 0x0d) pos += 2;
    const headEnd = buf.indexOf('\r\n\r\n', pos);
    if (headEnd === -1) break;
    const head = buf.slice(pos, headEnd).toString('utf8');
    const next = buf.indexOf(boundary, headEnd + 4);
    if (next === -1) break;
    const data = buf.slice(headEnd + 4, next - 2); // minus the CRLF before the boundary
    const name = (/name="([^"]*)"/i.exec(head) || [])[1];
    const filename = (/filename="([^"]*)"/i.exec(head) || [])[1];
    const type = (/content-type:\s*([^\r\n]+)/i.exec(head) || [])[1] || '';
    if (name !== undefined) {
      if (filename !== undefined) files.push({ name, filename, type, data });
      else fields[name] = data.toString('utf8').slice(0, 10000);
    }
    pos = next;
  }
  return { fields, files };
}
