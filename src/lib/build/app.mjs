// Starting and stopping the app being built, and running its acceptance checks against it.
// The harness does all of this itself: no Claude session starts the app it is graded on.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { runCommand, tail } from '../../../harness/hooks/lib/checks.mjs';
import { redact } from '../../../harness/hooks/lib/redact.mjs';
import { buildPaths, acceptanceScript } from './state.mjs';

/** A free TCP port on 127.0.0.1: the preferred one when it is free, else any. */
export async function freePort(preferred) {
  const tryPort = (p) =>
    new Promise((resolve) => {
      const srv = net.createServer();
      srv.unref();
      srv.once('error', () => resolve(null));
      srv.listen({ port: p, host: '127.0.0.1' }, () => {
        const got = srv.address().port;
        srv.close(() => resolve(got));
      });
    });
  if (preferred) {
    const got = await tryPort(preferred);
    if (got) return got;
  }
  return tryPort(0);
}

export function healthUrl(app, port) {
  const h = app.health || '/';
  if (/^https?:\/\//i.test(h)) return h.replace(/:\d+(?=\/|$)/, `:${port}`);
  return `http://127.0.0.1:${port}${h.startsWith('/') ? h : `/${h}`}`;
}

/** Stop a process and everything it started. Posix: its process group. Windows: taskkill /T. */
export function killPid(pid) {
  if (!pid) return;
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 15000 });
    else {
      try {
        process.kill(-pid, 'SIGKILL');
      } catch {
        process.kill(pid, 'SIGKILL');
      }
    }
  } catch {
    // already gone
  }
}

export function pidAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

function appEnv(app, port, extra = {}) {
  return { ...process.env, ...(app.env || {}), ...extra, PORT: String(port), HOST: '127.0.0.1', NODE_ENV: (app.env && app.env.NODE_ENV) || process.env.NODE_ENV || 'development', LIGHTSOUT_APP: '1' };
}

/**
 * Start the app from app.json for a check. Returns a handle: { port, url, pid, exited, stop() }.
 * Output goes to logs/app.log so a failure can show what the app printed.
 */
export async function startApp(root, app, { port, env, logName = 'app.log' } = {}) {
  const p = buildPaths(root);
  fs.mkdirSync(p.logs, { recursive: true });
  const logFile = path.join(p.logs, logName);
  const fd = fs.openSync(logFile, 'w');
  const child = spawn(app.start, { cwd: root, env: appEnv(app, port, env), shell: true, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', fd, fd] });
  fs.closeSync(fd);
  const handle = { port, url: `http://127.0.0.1:${port}`, pid: child.pid, child, logFile, exited: null };
  const done = new Promise((resolve) => {
    child.once('exit', (code, signal) => {
      handle.exited = { code, signal };
      resolve();
    });
    child.once('error', (err) => {
      handle.exited = { code: 127, error: err.message };
      resolve();
    });
  });
  handle.stop = async () => {
    if (!handle.exited) {
      killPid(child.pid);
      await Promise.race([done, new Promise((r) => setTimeout(r, 5000))]);
    }
  };
  return handle;
}

export function appLog(handle, lines = 40) {
  try {
    return redact(tail(fs.readFileSync(handle.logFile, 'utf8'), lines));
  } catch {
    return '';
  }
}

function tcpOpen(port) {
  return new Promise((resolve) => {
    const s = net.connect({ port, host: '127.0.0.1' });
    s.once('connect', () => {
      s.destroy();
      resolve(true);
    });
    s.once('error', () => resolve(false));
    s.setTimeout(1000, () => {
      s.destroy();
      resolve(false);
    });
  });
}

/** Wait until the app answers its health check (any HTTP answer below 500). */
export async function waitHealthy(handle, app, { timeoutSec = 90 } = {}) {
  const url = healthUrl(app, handle.port);
  const deadline = Date.now() + timeoutSec * 1000;
  let last = 'no answer yet';
  while (Date.now() < deadline) {
    if (handle.exited) return { ok: false, error: `the app stopped (exit ${handle.exited.code ?? handle.exited.signal}) before it answered ${url}` };
    if (app.health) {
      try {
        const ctl = new AbortController();
        const t = setTimeout(() => ctl.abort(), 3000);
        const r = await fetch(url, { signal: ctl.signal, redirect: 'manual' });
        clearTimeout(t);
        await r.arrayBuffer().catch(() => null);
        if (r.status < 500) return { ok: true, status: r.status, url };
        last = `${url} answered ${r.status}`;
      } catch (err) {
        last = `${url}: ${err.cause && err.cause.code ? err.cause.code : err.message}`;
      }
    } else if (await tcpOpen(handle.port)) return { ok: true, url };
    await new Promise((r) => setTimeout(r, 250));
  }
  return { ok: false, error: `the app did not answer its health check within ${timeoutSec}s (${last})` };
}

/** Start the app and leave it running after the build: for "Your app is running. Open ...". */
export function startDetached(root, app, { port, logName = 'app.log' } = {}) {
  const p = buildPaths(root);
  fs.mkdirSync(p.logs, { recursive: true });
  const fd = fs.openSync(path.join(p.logs, logName), 'w');
  const child = spawn(app.start, { cwd: root, env: appEnv(app, port), shell: true, windowsHide: true, detached: true, stdio: ['ignore', fd, fd] });
  fs.closeSync(fd);
  child.unref();
  return { pid: child.pid, port, logFile: path.join(p.logs, logName), exited: null, child };
}

/** A hash of the dependency manifests, so the harness reinstalls only when they change. */
const MANIFESTS = ['package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb', 'requirements.txt', 'pyproject.toml', 'poetry.lock', 'uv.lock', 'Pipfile.lock', 'go.mod', 'go.sum', 'Cargo.toml', 'Cargo.lock', 'Gemfile', 'Gemfile.lock', 'pom.xml', 'build.gradle', 'build.gradle.kts', 'composer.json', 'composer.lock'];

export function manifestHash(root) {
  const h = crypto.createHash('sha256');
  let any = false;
  for (const m of MANIFESTS) {
    try {
      h.update(m);
      h.update(fs.readFileSync(path.join(root, m)));
      any = true;
    } catch {
      // not there
    }
  }
  return any ? h.digest('hex') : null;
}

/**
 * Run each feature's acceptance script against the running app. Returns [{ id, ok, code, tail, ms }]
 * in the order given. Scripts make their own data, so a few run at once (concurrency).
 */
export async function runAcceptance(root, ids, { baseUrl, port, timeoutSec = 90, concurrency = 4 } = {}) {
  const out = new Array(ids.length);
  const one = async (i) => {
    const id = ids[i];
    const rel = acceptanceScript(id);
    if (!fs.existsSync(path.join(root, rel))) {
      out[i] = { id, ok: false, code: null, missing: true, tail: `no acceptance check at ${rel}` };
      return;
    }
    const env = { ...process.env, BASE_URL: baseUrl || '', PORT: port ? String(port) : '', LIGHTSOUT_ACCEPTANCE: '1', LIGHTSOUT_ROOT: root };
    const r = await runCommand(`node "${rel}"`, { cwd: root, env, timeoutSec });
    out[i] = { id, ok: r.code === 0, code: r.code, timedOut: r.timedOut, ms: r.ms, tail: redact(tail(r.output, 30)) };
  };
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(concurrency, ids.length)) }, async () => {
    while (next < ids.length) await one(next++);
  });
  await Promise.all(workers);
  return out;
}

/** True when the script parses. */
export function scriptParses(root, id) {
  const abs = path.join(root, acceptanceScript(id));
  if (!fs.existsSync(abs)) return false;
  const r = spawnSync(process.execPath, ['--check', abs], { encoding: 'utf8', timeout: 30000, windowsHide: true });
  return r.status === 0;
}

/**
 * The helper every acceptance script imports. Written by the harness, locked like the checks.
 * Node built-ins only: fetch, a cookie jar, simple asserts, run a command, and Playwright when
 * the app has it installed.
 */
export const ACCEPTANCE_LIB = `// Written by lightsout-harness. Acceptance checks import this. Do not edit: the harness puts it back.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';

export const BASE = (process.env.BASE_URL || '').replace(/\\/$/, '');
export const ROOT = process.env.LIGHTSOUT_ROOT || process.cwd();
let ran = 0;
let failed = 0;

export class CheckError extends Error {}

/** Fail the current check with a plain message. */
export function expect(ok, message) {
  if (!ok) throw new CheckError(message || 'expectation failed');
}

/** Run one named check. A failure is printed and makes the script exit 1; later checks still run. */
export async function check(name, fn) {
  ran++;
  try {
    await fn();
    console.log('PASS ' + name);
  } catch (err) {
    failed++;
    process.exitCode = 1;
    console.log('FAIL ' + name + ': ' + (err && err.message ? err.message : String(err)));
  }
}

process.on('beforeExit', () => {
  if (!ran) {
    console.log('FAIL no checks ran: an acceptance script must call check() at least once');
    process.exitCode = 1;
  }
});

/** A browser-like client: keeps cookies between calls, so sign-in flows work. */
export function client() {
  const jar = new Map();
  const call = async (method, url, { json, form, body, headers = {}, redirect = 'manual', timeoutMs = 15000 } = {}) => {
    const h = { ...headers };
    if (jar.size) h.cookie = [...jar].map(([k, v]) => k + '=' + v).join('; ');
    let payload = body;
    if (json !== undefined) {
      h['content-type'] = 'application/json';
      payload = JSON.stringify(json);
    } else if (form !== undefined) {
      h['content-type'] = 'application/x-www-form-urlencoded';
      payload = new URLSearchParams(form).toString();
    }
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    let r;
    try {
      r = await fetch(/^https?:/.test(url) ? url : BASE + url, { method, headers: h, body: payload, redirect, signal: ctl.signal });
    } catch (err) {
      throw new CheckError(method + ' ' + url + ' did not answer: ' + (err.cause && err.cause.code ? err.cause.code : err.message));
    } finally {
      clearTimeout(timer);
    }
    const set = typeof r.headers.getSetCookie === 'function' ? r.headers.getSetCookie() : (r.headers.get('set-cookie') || '').split(/,(?=\\s*[^;=]+=)/).filter(Boolean);
    for (const c of set) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      if (i > 0) jar.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
    }
    const text = await r.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
    return { status: r.status, headers: r.headers, text, json: data, location: r.headers.get('location') };
  };
  return {
    get: (url, o) => call('GET', url, o),
    post: (url, o) => call('POST', url, o),
    put: (url, o) => call('PUT', url, o),
    patch: (url, o) => call('PATCH', url, o),
    delete: (url, o) => call('DELETE', url, o),
    request: call,
    cookies: jar
  };
}

/** One shared client for scripts that do not need separate users. */
export const http = client();

/** Run a command in the project folder. Resolves { code, output }. */
export function run(cmd, { cwd = ROOT, env = {}, timeoutSec = 120 } = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, { cwd, env: { ...process.env, ...env }, shell: true, windowsHide: true });
    let output = '';
    child.stdout.on('data', (d) => (output += d));
    child.stderr.on('data', (d) => (output += d));
    const t = setTimeout(() => child.kill('SIGKILL'), timeoutSec * 1000);
    child.on('close', (code) => {
      clearTimeout(t);
      resolve({ code, output });
    });
  });
}

/** Drive a real browser when the app has Playwright installed. fn gets a Playwright page at BASE. */
export async function withPage(fn) {
  let pw;
  try {
    pw = createRequire(path.join(ROOT, 'package.json'))('playwright');
  } catch {
    throw new CheckError('Playwright is not installed in the app. app.json says the UI is checked with Playwright: add it as a dev dependency and run "npx playwright install chromium".');
  }
  const browser = await pw.chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(BASE + '/');
    await fn(page);
  } finally {
    await browser.close();
  }
}

export function summary() {
  return { ran, failed };
}
`;
