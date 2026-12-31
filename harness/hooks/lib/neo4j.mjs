// A zero-dependency Neo4j client over the HTTP Query API (POST /db/<db>/query/v2, Neo4j 5.19+,
// on by default since 5.25). Node 18 has fetch, so no driver is needed.
// The password lives only in .lightsout/secrets/neo4j.json. It is never printed, logged or returned:
// the client keeps the auth header in a closure, and its errors never include it.
import fs from 'node:fs';
import path from 'node:path';
import { CONFIG_DIR, readJson } from './common.mjs';
import { lightsoutCommand } from './cli-command.mjs';

export const SECRETS_DIR = `${CONFIG_DIR}/secrets`;
export const SECRETS_FILE = 'neo4j.json';
const DOWN_FILE = 'neo4j-down.json';
const DOWN_FOR_MS = 30_000;

export function secretsPath(root) {
  return path.join(root, SECRETS_DIR, SECRETS_FILE);
}

export class Neo4jError extends Error {
  constructor(message, { code = 'Neo4j.Unknown', status = 0, kind = 'query' } = {}) {
    super(message);
    this.name = 'Neo4jError';
    this.code = code;
    this.status = status;
    this.kind = kind; // 'auth' | 'down' | 'timeout' | 'query'
  }
}

/** Read the connection settings. Returns null when there are none. The object holds the password: never log it. */
export function readNeo4jSettings(root) {
  const s = readJson(secretsPath(root), null);
  if (!s || typeof s !== 'object' || !s.url || !s.password) return null;
  return s;
}

/**
 * Save the connection settings to .lightsout/secrets/neo4j.json: owner-only (0600) where the OS allows,
 * and kept out of git by a .gitignore inside the folder (on top of the repo's own .gitignore line).
 */
export function writeNeo4jSettings(root, settings) {
  const dir = path.join(root, SECRETS_DIR);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const gi = path.join(dir, '.gitignore');
  if (!fs.existsSync(gi)) fs.writeFileSync(gi, '# Secrets for lightsout-harness. Never commit these.\n*\n');
  const file = secretsPath(root);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(settings, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
  try {
    fs.chmodSync(file, 0o600);
    fs.chmodSync(dir, 0o700);
  } catch {
    // Windows: modes are not enforced; the file sits in the user's own repo folder.
  }
  return file;
}

function downFile(root) {
  return path.join(root, CONFIG_DIR, 'state', DOWN_FILE);
}

/** Remember that Neo4j did not answer, so hooks skip it for a while instead of waiting on it every prompt. */
export function markDown(root, reason = 'down') {
  try {
    fs.mkdirSync(path.dirname(downFile(root)), { recursive: true });
    fs.writeFileSync(downFile(root), JSON.stringify({ at: Date.now(), reason: String(reason).slice(0, 200) }));
  } catch {
    // ignore
  }
}

export function markUp(root) {
  try {
    fs.rmSync(downFile(root), { force: true });
  } catch {
    // ignore
  }
}

export function recentlyDown(root, now = Date.now()) {
  const d = readJson(downFile(root), null);
  return !!(d && typeof d.at === 'number' && now - d.at < DOWN_FOR_MS);
}

/**
 * Make a client. `run(statement, parameters)` returns { fields, rows } where rows are plain objects.
 * Every call has a timeout; errors are Neo4jError with kind 'auth', 'down', 'timeout' or 'query'.
 */
export function createClient({ url, user = 'neo4j', password, database = 'neo4j', timeoutMs = 5000, fetchImpl = globalThis.fetch, root } = {}) {
  if (!url) throw new Neo4jError('No Neo4j URL.', { kind: 'down' });
  if (typeof fetchImpl !== 'function') throw new Neo4jError('This Node has no fetch. Use Node 18 or newer.', { kind: 'down' });
  const base = String(url).replace(/\/+$/, '');
  const endpoint = `${base}/db/${encodeURIComponent(database)}/query/v2`;
  const auth = `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;

  async function post(body, ms) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), Math.max(50, ms));
    let res;
    try {
      res = await fetchImpl(endpoint, {
        method: 'POST',
        headers: { Authorization: auth, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(body),
        signal: ac.signal
      });
    } catch (err) {
      clearTimeout(timer);
      if (ac.signal.aborted) throw new Neo4jError(`Neo4j did not answer within ${ms} ms.`, { kind: 'timeout' });
      throw new Neo4jError(`Neo4j is not reachable at ${base} (${err && err.cause && err.cause.code ? err.cause.code : 'no connection'}).`, { kind: 'down' });
    }
    // Keep the timer running until the whole body is read: a server can send its headers
    // and then stall, and the hooks rely on this timeout to fail open.
    let text = '';
    try {
      const stalled = new Promise((_, reject) => {
        if (ac.signal.aborted) reject(new Error('aborted'));
        ac.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
      stalled.catch(() => {});
      text = await Promise.race([res.text(), stalled]);
    } catch {
      if (ac.signal.aborted) throw new Neo4jError(`Neo4j did not answer within ${ms} ms.`, { kind: 'timeout' });
      text = '';
    } finally {
      clearTimeout(timer);
    }
    if (res.status === 401 || res.status === 403) throw new Neo4jError(`Neo4j refused the saved password. Run: ${lightsoutCommand('graph up', { dir: root })}`, { kind: 'auth', status: res.status, code: 'Neo.ClientError.Security.Unauthorized' });
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    const errors = json && Array.isArray(json.errors) ? json.errors : [];
    if (errors.length) {
      const e = errors[0] || {};
      const auth401 = /Security\.(Unauthorized|AuthenticationRateLimit|CredentialsExpired)/.test(String(e.code));
      throw new Neo4jError(`${e.code || 'Neo4j error'}: ${String(e.message || '').slice(0, 300)}`, { kind: auth401 ? 'auth' : 'query', status: res.status, code: e.code });
    }
    if (res.status >= 400 || !json) throw new Neo4jError(`Neo4j answered HTTP ${res.status}.`, { kind: res.status >= 500 ? 'down' : 'query', status: res.status });
    return json;
  }

  const client = {
    url: base,
    database,
    async run(statement, parameters = {}, { timeoutMs: ms = timeoutMs } = {}) {
      const json = await post({ statement, parameters }, ms);
      const data = json.data || {};
      const fields = Array.isArray(data.fields) ? data.fields : [];
      const values = Array.isArray(data.values) ? data.values : [];
      const rows = values.map((v) => Object.fromEntries(fields.map((f, i) => [f, plain(v[i])])));
      return { fields, rows, counters: json.counters || null };
    },
    async ping({ timeoutMs: ms = timeoutMs } = {}) {
      const r = await client.run('RETURN 1 AS ok', {}, { timeoutMs: ms });
      return !!(r.rows[0] && r.rows[0].ok === 1);
    },
    toJSON() {
      return { url: base, database };
    }
  };
  // util.inspect / console.log show only the URL and database.
  Object.defineProperty(client, Symbol.for('nodejs.util.inspect.custom'), { value: () => `Neo4jClient(${base}, ${database})` });
  return client;
}

/** Query API values: plain JSON already, except nodes and relationships, which come as objects with properties. */
function plain(v) {
  if (v && typeof v === 'object' && !Array.isArray(v) && 'elementId' in v && 'properties' in v) return v.properties;
  if (Array.isArray(v)) return v.map(plain);
  return v;
}

/**
 * A client for this repo, or null when Neo4j is not set up, turned off, or failed in the last 30 seconds.
 * Never throws.
 */
export function neo4jFor(root, cfg = {}, { timeoutMs, fetchImpl, ignoreDown = false } = {}) {
  try {
    const n = (cfg.graph && cfg.graph.neo4j) || {};
    if (n.enabled === false || process.env.LIGHTSOUT_NEO4J === '0') return null;
    const s = readNeo4jSettings(root);
    if (!s) return null;
    if (!ignoreDown && recentlyDown(root)) return null;
    return createClient({ url: s.url, user: s.user || 'neo4j', password: s.password, database: s.database || 'neo4j', timeoutMs: timeoutMs ?? n.queryTimeoutMs ?? 1500, fetchImpl, root });
  } catch {
    return null;
  }
}

/** Run `fn` with a hard time limit. Resolves to the fallback value on timeout or error. */
export async function withBudget(ms, fn, fallback = null) {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(fn),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(fallback), Math.max(10, ms));
      })
    ]);
  } catch {
    return fallback;
  } finally {
    clearTimeout(timer);
  }
}
