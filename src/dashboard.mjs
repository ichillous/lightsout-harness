// `lightsout-harness dashboard`: a local, read-only web dashboard for the code graph and the build.
// Serves plain HTML, CSS and JS from harness/dashboard (no CDN, no dependencies) on 127.0.0.1 only.
// Data comes from Neo4j when it is up, else from .lightsout/graph.json. It pushes an update over
// server-sent events whenever a graph sync, a run round, the lessons or the activity log change, so the
// page refreshes on every code change while the app is built, and after.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CONFIG_DIR, loadConfig, writeJson, readJson, DEFAULT_CONFIG } from '../harness/hooks/lib/common.mjs';
import { neo4jFor, markDown } from '../harness/hooks/lib/neo4j.mjs';
import { syncStatusPath, activityPath } from '../harness/hooks/lib/graph-sync.mjs';
import { lessonsPath } from '../harness/hooks/lib/lessons.mjs';
import { pidAlive } from '../harness/hooks/lib/sync-queue.mjs';
import { localProvider, neo4jProvider, diskData } from './lib/graph-data.mjs';
import { lightsoutPrefix } from './lib/launcher.mjs';

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const ASSETS_DIR = path.join(PKG, 'harness', 'dashboard');
const ASSETS = { '/': ['index.html', 'text/html; charset=utf-8'], '/index.html': ['index.html', 'text/html; charset=utf-8'], '/app.css': ['app.css', 'text/css; charset=utf-8'], '/app.js': ['app.js', 'text/javascript; charset=utf-8'], '/favicon.svg': ['favicon.svg', 'image/svg+xml'] };
export const HOST = '127.0.0.1';

const SECURITY_HEADERS = {
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cache-Control': 'no-store'
};

export function dashboardStatePath(root) {
  return path.join(root, CONFIG_DIR, 'state', 'dashboard.json');
}

/** The dashboard already running for this repo, if any: { url, pid }. */
export function runningDashboard(root) {
  const d = readJson(dashboardStatePath(root), null);
  return d && d.url && pidAlive(d.pid) ? d : null;
}

function runProgressFiles(root) {
  const dir = path.join(root, CONFIG_DIR, 'runs');
  try {
    const ids = fs.readdirSync(dir).sort().slice(-2);
    return ids.flatMap((id) => [path.join(dir, id, 'progress.json'), path.join(dir, id, 'summary.json')]);
  } catch {
    return [];
  }
}

/** A fingerprint of everything the page shows; it changes on every sync, round, lesson or activity line. */
export function pulse(root) {
  const files = [syncStatusPath(root), activityPath(root), lessonsPath(root), path.join(root, CONFIG_DIR, 'graph.json'), ...runProgressFiles(root)];
  return files
    .map((f) => {
      try {
        const st = fs.statSync(f);
        return `${f}:${st.size}:${st.mtimeMs}`;
      } catch {
        return `${f}:-`;
      }
    })
    .join('|');
}

function listen(server, port) {
  return new Promise((resolve, reject) => {
    const onErr = (err) => {
      server.off('listening', onOk);
      reject(err);
    };
    const onOk = () => {
      server.off('error', onErr);
      resolve(server.address().port);
    };
    server.once('error', onErr);
    server.once('listening', onOk);
    server.listen(port, HOST);
  });
}

/**
 * Start the dashboard. Options: root (repo), port (default from config, 4747; next free one if taken;
 * 0 picks any), pollMs (how often to look for changes), idleMinutes (stop after this long with no
 * page open; 0 = never), client (a Neo4j client, for tests), log.
 * Returns { url, port, server, close(), broadcast() }.
 */
export async function startDashboard({ root, cfg, port, pollMs = 1000, idleMinutes = 0, client, log = console.log, writeState = true } = {}) {
  const config = cfg || loadConfig(root);
  const want = port ?? (config.dashboard && config.dashboard.port) ?? DEFAULT_CONFIG.dashboard.port;
  const clients = new Set();
  let cache = new Map();
  let lastActive = Date.now();
  let bound = 0;

  const provider = async (fn) => {
    const c = client === undefined ? neo4jFor(root, config) : client;
    if (c) {
      try {
        return await fn(neo4jProvider(c));
      } catch (err) {
        if (client === undefined) markDown(root, err && err.kind);
      }
    }
    return fn(localProvider(root, config));
  };
  const cached = async (key, fn) => {
    if (cache.has(key)) return cache.get(key);
    const v = await fn();
    cache.set(key, v);
    if (cache.size > 200) cache = new Map([...cache].slice(-100));
    return v;
  };

  const api = {
    '/api/summary': () => cached('summary', () => provider((p) => p.summary())),
    '/api/hotspots': () => cached('hotspots', () => provider((p) => p.hotspots())),
    '/api/coverage': () => cached('coverage', () => provider((p) => p.coverage())),
    '/api/run': async () => diskData(root).run,
    '/api/lessons': async () => diskData(root).lessons,
    '/api/activity': async () => {
      const d = diskData(root);
      return { events: d.activity, sync: d.sync, commits: await cached('commits', () => provider((p) => p.commits())) };
    },
    '/api/all': async () => {
      const d = diskData(root);
      const [summary, hotspots, coverage, commits] = await Promise.all([api['/api/summary'](), api['/api/hotspots'](), api['/api/coverage'](), cached('commits', () => provider((p) => p.commits()))]);
      return { repo: path.basename(root), cmd: lightsoutPrefix({ dir: root }), summary, hotspots, coverage, run: d.run, lessons: d.lessons, activity: { events: d.activity, sync: d.sync, commits }, at: new Date().toISOString() };
    }
  };

  const server = http.createServer(async (req, res) => {
    lastActive = Date.now();
    const send = (status, body, type = 'application/json; charset=utf-8') => {
      res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': type });
      res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
    };
    // Only this machine, by this exact host name: blocks other sites in the browser from reading it (DNS rebinding).
    const hostOk = [`${HOST}:${bound}`, `localhost:${bound}`].includes(String(req.headers.host || '').toLowerCase());
    if (!hostOk) return send(403, { error: 'This dashboard only answers on 127.0.0.1.' });
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      return send(405, { error: 'The dashboard is read-only.' });
    }
    const url = new URL(req.url, `http://${HOST}:${bound}`);
    try {
      if (url.pathname === '/events') {
        res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'text/event-stream; charset=utf-8', Connection: 'keep-alive' });
        res.write(`retry: 2000\nevent: hello\ndata: ${JSON.stringify({ at: new Date().toISOString() })}\n\n`);
        clients.add(res);
        req.on('close', () => clients.delete(res));
        return;
      }
      if (ASSETS[url.pathname]) {
        const [file, type] = ASSETS[url.pathname];
        return send(200, fs.readFileSync(path.join(ASSETS_DIR, file)), type);
      }
      if (url.pathname === '/api/map') {
        const prefix = url.searchParams.get('prefix') || '';
        return send(200, await cached(`map:${prefix}`, () => provider((p) => p.map(prefix))));
      }
      if (api[url.pathname]) return send(200, await api[url.pathname]());
      return send(404, { error: 'Not found' });
    } catch (err) {
      return send(500, { error: String((err && err.message) || err).slice(0, 200) });
    }
  });

  const tryPorts = want === 0 ? [0] : [want, ...Array.from({ length: 20 }, (_, i) => want + i + 1), 0];
  for (const p of tryPorts) {
    try {
      bound = await listen(server, p);
      break;
    } catch (err) {
      if (err.code !== 'EADDRINUSE' && err.code !== 'EACCES') throw err;
    }
  }
  const url = `http://${HOST}:${bound}/`;

  const broadcast = (reason = 'change') => {
    cache = new Map();
    const msg = `event: update\ndata: ${JSON.stringify({ reason, at: new Date().toISOString() })}\n\n`;
    for (const c of clients) c.write(msg);
  };

  let last = pulse(root);
  const timer = setInterval(() => {
    const now = pulse(root);
    if (now !== last) {
      last = now;
      broadcast('sync');
    }
    if (idleMinutes > 0 && !clients.size && Date.now() - lastActive > idleMinutes * 60_000) close();
  }, pollMs);
  const beat = setInterval(() => {
    for (const c of clients) c.write(': keep-alive\n\n');
  }, 15000);
  timer.unref();
  beat.unref();

  if (writeState) writeJson(dashboardStatePath(root), { url, pid: process.pid, startedAt: new Date().toISOString() });
  let closed = false;
  function close() {
    if (closed) return Promise.resolve();
    closed = true;
    clearInterval(timer);
    clearInterval(beat);
    for (const c of clients) c.end();
    clients.clear();
    try {
      const d = readJson(dashboardStatePath(root), null);
      if (writeState && d && d.pid === process.pid) fs.rmSync(dashboardStatePath(root), { force: true });
    } catch {
      // ignore
    }
    return new Promise((resolve) => server.close(() => resolve()));
  }
  log(`Dashboard: ${url}  (read-only, this computer only; it updates itself on every code change)`);
  return { url, port: bound, server, close, broadcast };
}

/**
 * Start the dashboard in the background for this repo unless one is running. Returns its URL, or null.
 * Used by `run`, so the dashboard is up while the factory builds and stays up after.
 */
export async function ensureDashboard(root, { binPath, idleMinutes = 720, waitMs = 5000 } = {}) {
  const cur = runningDashboard(root);
  if (cur) return cur.url;
  const bin = binPath || path.join(PKG, 'cli', 'lightsout-harness.js');
  try {
    const child = spawn(process.execPath, [bin, 'dashboard', '--idle-minutes', String(idleMinutes)], { cwd: root, detached: true, stdio: 'ignore', windowsHide: true });
    child.unref();
  } catch {
    return null;
  }
  const until = Date.now() + waitMs;
  while (Date.now() < until) {
    const d = runningDashboard(root);
    if (d) return d.url;
    await new Promise((r) => setTimeout(r, 100));
  }
  return null;
}
