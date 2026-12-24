// Installs, starts and stops Neo4j for a repo, with no clicks.
// Order of preference: Docker (any OS, when the Docker engine is running), then the native package
// (Homebrew on Mac, Neo4j's apt/yum repo on Linux, the official server zip plus Java 21 on Windows).
// Each repo gets its own Neo4j (its own container or its own data folder) on its own local ports,
// bound to 127.0.0.1 only, with a strong random password kept only in .lightsout/secrets/neo4j.json.
// The password is never printed, logged or put on a command line we build for Docker.
// planNeo4jInstall and dockerRunArgs are pure so every OS is testable from any OS.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { DEFAULT_CONFIG, readJson } from '../../harness/hooks/lib/common.mjs';
import { readNeo4jSettings, writeNeo4jSettings, createClient, markUp, markDown, SECRETS_DIR } from '../../harness/hooks/lib/neo4j.mjs';

export const NEO4J_DOCS = {
  docker: 'https://neo4j.com/docs/operations-manual/current/docker/introduction/',
  debian: 'https://neo4j.com/docs/operations-manual/current/installation/linux/debian/',
  rpm: 'https://neo4j.com/docs/operations-manual/current/installation/linux/rpm/',
  windows: 'https://neo4j.com/docs/operations-manual/current/installation/windows/',
  linux: 'https://neo4j.com/docs/operations-manual/current/installation/linux/',
  desktop: 'https://neo4j.com/download/'
};

const APT_KEY = 'https://debian.neo4j.com/neotechnology.gpg.key';

export function neo4jConfig(cfg = {}) {
  return { ...DEFAULT_CONFIG.graph.neo4j, ...((cfg.graph && cfg.graph.neo4j) || {}) };
}

/** A strong random password: 32 URL-safe characters (Neo4j's minimum is 8). */
export function generatePassword() {
  return crypto.randomBytes(24).toString('base64url');
}

/** A stable short name for this repo: folder name plus a hash of its full path. */
export function repoSlug(root) {
  let real = root;
  try {
    real = fs.realpathSync(root);
  } catch {
    // keep the given path
  }
  const name = path.basename(real).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'repo';
  const hash = crypto.createHash('sha1').update(real.toLowerCase()).digest('hex').slice(0, 8);
  return `${name}-${hash}`;
}

/** Local ports for this repo's Neo4j, picked from the repo's hash so two repos rarely collide (20000-23999). */
export function defaultPorts(root) {
  const h = parseInt(crypto.createHash('sha1').update(repoSlug(root)).digest('hex').slice(0, 6), 16);
  const http = 20000 + (h % 2000) * 2;
  return { http, bolt: http + 1 };
}

const winget = (id) => `winget install --id ${id} -e --source winget --accept-package-agreements --accept-source-agreements`;

/** PowerShell: download the official Windows server zip into %LOCALAPPDATA%\lightsout\neo4j and unpack it. */
export function windowsZipCommand(version) {
  const v = String(version).replace(/[^0-9.]/g, '');
  return [
    `$v='${v}'`,
    "$d=Join-Path $env:LOCALAPPDATA 'lightsout\\neo4j'",
    'New-Item -ItemType Directory -Force -Path $d | Out-Null',
    '$z=Join-Path $d "neo4j-community-$v-windows.zip"',
    'Invoke-WebRequest -UseBasicParsing -Uri "https://dist.neo4j.org/neo4j-community-$v-windows.zip" -OutFile $z',
    'Expand-Archive -Force -Path $z -DestinationPath $d',
    'Remove-Item $z'
  ].join('; ');
}

export function aptCommand(sudo = 'sudo ') {
  return [
    `${sudo}mkdir -p /etc/apt/keyrings`,
    `curl -fsSL ${APT_KEY} | ${sudo}gpg --dearmor --yes -o /etc/apt/keyrings/neotechnology.gpg`,
    `echo 'deb [signed-by=/etc/apt/keyrings/neotechnology.gpg] https://debian.neo4j.com stable latest' | ${sudo}tee /etc/apt/sources.list.d/neo4j.list >/dev/null`,
    `${sudo}apt-get update -qq`,
    `${sudo}apt-get install -y neo4j`
  ].join(' && ');
}

export function rpmCommand(sudo = 'sudo ') {
  return [
    `${sudo}rpm --import ${APT_KEY}`,
    `printf '[neo4j]\\nname=Neo4j RPM Repository\\nbaseurl=https://yum.neo4j.com/stable/latest\\nenabled=1\\ngpgcheck=1\\n' | ${sudo}tee /etc/yum.repos.d/neo4j.repo >/dev/null`,
    `${sudo}dnf install -y neo4j`
  ].join(' && ');
}

/**
 * Pure: how to get Neo4j onto this machine.
 * - os: 'mac' | 'windows' | 'linux'; pm: package manager or null
 * - docker: 'running' | 'installed' | null (installed means the engine is not running)
 * - java: major Java version or null; present: a neo4j server is already installed
 * Returns { method: 'docker'|'native'|null, action: 'present'|'install'|'manual', shell?, cmd?, note? }.
 */
export function planNeo4jInstall({ os: kind, pm = null, docker = null, java = null, present = false, sudo = 'sudo ', sudoOk = true, zipVersion = DEFAULT_CONFIG.graph.neo4j.windowsZipVersion }) {
  if (docker === 'running') return { method: 'docker', action: 'present', note: 'Docker is running, so Neo4j runs in a container.' };
  if (present) return { method: 'native', action: 'present' };
  const dockerHint = docker === 'installed' ? ' Or start Docker and run: npx lightsout-harness graph up' : '';
  if (kind === 'mac') {
    if (pm === 'brew') return { method: 'native', action: 'install', shell: 'posix', cmd: 'brew install neo4j' };
    return { method: null, action: 'manual', note: `Install Docker Desktop or Homebrew, then run: npx lightsout-harness graph up.${dockerHint}` };
  }
  if (kind === 'linux') {
    const cmd = pm === 'apt' ? aptCommand(sudo) : pm === 'dnf' ? rpmCommand(sudo) : null;
    if (!cmd) return { method: null, action: 'manual', note: `Install Docker, or Neo4j from ${NEO4J_DOCS.linux}, then run: npx lightsout-harness graph up.${dockerHint}` };
    if (!sudoOk) return { method: null, action: 'manual', note: `Run this yourself (it asks for your password): ${cmd}${dockerHint}` };
    return { method: 'native', action: 'install', shell: 'posix', cmd };
  }
  // Windows without a running Docker: the official server zip. It needs Java 21 or newer.
  const zip = windowsZipCommand(zipVersion);
  if (java && java >= 21) return { method: 'native', action: 'install', shell: 'powershell', cmd: zip };
  if (pm === 'winget') return { method: 'native', action: 'install', shell: 'powershell', cmd: `${winget('Microsoft.OpenJDK.21')}; if ($LASTEXITCODE -eq 0) { ${zip} }` };
  return { method: null, action: 'manual', note: `Install Docker Desktop, or Java 21 and the Neo4j zip from ${NEO4J_DOCS.windows}. Neo4j Desktop (${NEO4J_DOCS.desktop}) also works for browsing.${dockerHint}` };
}

/** Pure: the docker run arguments. The password goes in through an env file, never on the command line. */
export function dockerRunArgs({ name, volume, ports, image, heap, pagecache, envFile }) {
  return [
    'run',
    '-d',
    '--name',
    name,
    '--restart',
    'unless-stopped',
    '--label',
    'lightsout-harness=neo4j',
    '-p',
    `127.0.0.1:${ports.http}:7474`,
    '-p',
    `127.0.0.1:${ports.bolt}:7687`,
    '-v',
    `${volume}:/data`,
    '--env-file',
    envFile,
    '-e',
    `NEO4J_server_memory_heap_initial__size=${heap}`,
    '-e',
    `NEO4J_server_memory_heap_max__size=${heap}`,
    '-e',
    `NEO4J_server_memory_pagecache_size=${pagecache}`,
    image
  ];
}

/** Pure: the neo4j.conf for a repo's own native Neo4j (data in its own folder, local ports only). */
export function nativeConf({ home, ports, heap, pagecache }) {
  const p = (x) => x.split(path.sep).join('/');
  return [
    '# Written by lightsout-harness for one repo. Data lives in this folder.',
    `server.directories.data=${p(path.join(home, 'data'))}`,
    `server.directories.logs=${p(path.join(home, 'logs'))}`,
    `server.directories.run=${p(path.join(home, 'run'))}`,
    `server.directories.import=${p(path.join(home, 'import'))}`,
    'server.default_listen_address=127.0.0.1',
    `server.http.listen_address=127.0.0.1:${ports.http}`,
    `server.http.advertised_address=127.0.0.1:${ports.http}`,
    `server.bolt.listen_address=127.0.0.1:${ports.bolt}`,
    `server.bolt.advertised_address=127.0.0.1:${ports.bolt}`,
    'server.https.enabled=false',
    `server.memory.heap.initial_size=${heap}`,
    `server.memory.heap.max_size=${heap}`,
    `server.memory.pagecache.size=${pagecache}`,
    ''
  ].join('\n');
}

// ---- Detection (impure) ---------------------------------------------------------------------

export function defaultExec(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true, timeout: opts.timeout ?? 60000, env: opts.env || process.env, shell: opts.shell ?? false });
  return { status: r.error ? 127 : r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}

export function dockerState(exec = defaultExec) {
  const r = exec('docker', ['info', '--format', '{{.ServerVersion}}'], { timeout: 20000 });
  if (r.status === 0 && r.stdout.trim()) return 'running';
  const v = exec('docker', ['--version'], { timeout: 10000 });
  return v.status === 0 ? 'installed' : null;
}

export function javaMajor(exec = defaultExec) {
  const r = exec('java', ['-version'], { timeout: 15000 });
  if (r.status !== 0) return null;
  const m = `${r.stderr}${r.stdout}`.match(/version "(\d+)(?:\.(\d+))?/);
  if (!m) return null;
  return m[1] === '1' ? Number(m[2]) : Number(m[1]);
}

/** The neo4j launcher: on PATH, or the zip unpacked by setup on Windows. */
export function findNeo4jBin({ env = process.env, platform = process.platform, onPath } = {}) {
  if (onPath && onPath('neo4j')) return { neo4j: 'neo4j', admin: 'neo4j-admin' };
  if (platform === 'win32' && env.LOCALAPPDATA) {
    const d = path.join(env.LOCALAPPDATA, 'lightsout', 'neo4j');
    let dirs = [];
    try {
      dirs = fs.readdirSync(d).filter((x) => /^neo4j-community-/.test(x)).sort().reverse();
    } catch {
      dirs = [];
    }
    for (const x of dirs) {
      const bin = path.join(d, x, 'bin');
      if (fs.existsSync(path.join(bin, 'neo4j.bat'))) return { neo4j: path.join(bin, 'neo4j.bat'), admin: path.join(bin, 'neo4j-admin.bat') };
    }
  }
  return null;
}

// ---- Lifecycle -------------------------------------------------------------------------------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function newSettings(root, ncfg) {
  const ports = defaultPorts(root);
  const slug = repoSlug(root);
  return {
    url: `http://127.0.0.1:${ports.http}`,
    user: 'neo4j',
    password: generatePassword(),
    database: 'neo4j',
    method: null,
    ports,
    container: `lightsout-neo4j-${slug}`,
    volume: `lightsout-neo4j-${slug}`,
    home: path.join(os.homedir(), '.lightsout', 'neo4j', slug),
    image: ncfg.image,
    heap: ncfg.heap,
    pagecache: ncfg.pagecache,
    createdAt: new Date().toISOString()
  };
}

async function waitReady(settings, { fetchImpl, timeoutMs = 120000, poll = 1000 } = {}) {
  const client = createClient({ url: settings.url, user: settings.user, password: settings.password, database: settings.database, timeoutMs: 5000, fetchImpl });
  const until = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < until) {
    try {
      if (await client.ping()) return { ok: true, client };
    } catch (err) {
      last = err;
      if (err.kind === 'auth') return { ok: false, auth: true, client };
    }
    await sleep(poll);
  }
  return { ok: false, error: last ? last.message : 'Neo4j did not start in time.' };
}

function dockerUp(settings, { exec, root }) {
  const inspect = exec('docker', ['inspect', '-f', '{{.State.Running}}', settings.container], { timeout: 20000 });
  if (inspect.status === 0) {
    if (inspect.stdout.trim() === 'true') return { ok: true, started: false };
    const s = exec('docker', ['start', settings.container], { timeout: 60000 });
    return { ok: s.status === 0, started: true, error: s.status === 0 ? null : 'docker start failed' };
  }
  // A one-use env file in the secrets folder carries the password into the container, then is deleted.
  const envFile = path.join(root, SECRETS_DIR, `neo4j-${process.pid}.env`);
  fs.mkdirSync(path.dirname(envFile), { recursive: true });
  fs.writeFileSync(envFile, `NEO4J_AUTH=neo4j/${settings.password}\n`, { mode: 0o600 });
  try {
    const r = exec('docker', dockerRunArgs({ name: settings.container, volume: settings.volume, ports: settings.ports, image: settings.image, heap: settings.heap, pagecache: settings.pagecache, envFile }), { timeout: 600000 });
    return { ok: r.status === 0, started: true, created: true, error: r.status === 0 ? null : `docker run failed: ${redactLine(r.stderr)}` };
  } finally {
    fs.rmSync(envFile, { force: true });
  }
}

function dockerRemove(settings, exec) {
  exec('docker', ['rm', '-f', settings.container], { timeout: 60000 });
  exec('docker', ['volume', 'rm', '-f', settings.volume], { timeout: 60000 });
}

function nativeUp(settings, { exec, bins, spawnImpl = spawn, platform = process.platform }) {
  const home = settings.home;
  const conf = path.join(home, 'conf');
  const env = { ...process.env, NEO4J_CONF: conf };
  const first = !fs.existsSync(path.join(conf, 'neo4j.conf'));
  for (const d of ['conf', 'data', 'logs', 'run', 'import']) fs.mkdirSync(path.join(home, d), { recursive: true });
  // The conf is ours: rewritten each time, so memory changes in the config apply on the next start.
  fs.writeFileSync(path.join(conf, 'neo4j.conf'), nativeConf({ home, ports: settings.ports, heap: settings.heap, pagecache: settings.pagecache }));
  if (first) {
    // neo4j-admin takes the password as an argument; this runs once, before the first start.
    const r = exec(bins.admin, ['dbms', 'set-initial-password', settings.password], { env, timeout: 120000, shell: platform === 'win32' });
    if (r.status !== 0) return { ok: false, error: 'neo4j-admin could not set the password' };
  }
  if (platform === 'win32') {
    const out = fs.openSync(path.join(home, 'logs', 'console.log'), 'a');
    const child = spawnImpl(bins.neo4j, ['console'], { env, detached: true, stdio: ['ignore', out, out], windowsHide: true, shell: true });
    child.unref();
    fs.writeFileSync(path.join(home, 'run', 'lightsout.pid'), String(child.pid));
    return { ok: true, started: true };
  }
  const r = exec(bins.neo4j, ['start'], { env, timeout: 120000 });
  // "already running" exits non-zero on some versions; readiness is checked next anyway.
  return { ok: true, started: r.status === 0 };
}

function redactLine(s) {
  return String(s || '').split('\n').filter(Boolean).slice(-2).join(' ').replace(/NEO4J_AUTH=\S+/g, 'NEO4J_AUTH=[REDACTED]').slice(0, 300);
}

/**
 * Start this repo's Neo4j, creating it the first time. Returns { ok, method, url, browser, line }.
 * Never throws for a missing install: ok false and a one-line reason, and the harness keeps using graph.json.
 * Options for tests: exec, fetchImpl, onPath, platform, ports, waitMs.
 */
export async function graphUp(root, { cfg = {}, log = console.log, exec = defaultExec, fetchImpl, onPath, platform = process.platform, ports, waitMs = 120000, poll } = {}) {
  const ncfg = neo4jConfig(cfg);
  let settings = readNeo4jSettings(root);
  const fresh = !settings;
  if (!settings) settings = newSettings(root, ncfg);
  if (ports) {
    settings.ports = ports;
    settings.url = `http://127.0.0.1:${ports.http}`;
  }
  const docker = dockerState(exec);
  const bins = findNeo4jBin({ platform, onPath });
  let method = settings.method;
  if (method === 'docker' && docker !== 'running') method = bins ? 'native' : null;
  if (method === 'native' && !bins) method = docker === 'running' ? 'docker' : null;
  if (!method) method = docker === 'running' ? 'docker' : bins ? 'native' : null;
  if (!method) {
    const line = docker === 'installed' ? 'Neo4j: Docker is installed but not running. Start Docker, then run: npx lightsout-harness graph up' : 'Neo4j is not installed. Run: npx lightsout-harness setup   (the harness keeps working on graph.json)';
    log(line);
    return { ok: false, method: null, line };
  }
  if (method !== settings.method && !fresh) {
    // Moving between Docker and native starts a new, empty database: new password too.
    settings = { ...newSettings(root, ncfg), ports: settings.ports, url: settings.url };
  }
  settings.method = method;
  // Memory settings changed in the config: recreate the container (the data volume stays).
  const memChanged = settings.heap !== ncfg.heap || settings.pagecache !== ncfg.pagecache;
  settings.heap = ncfg.heap;
  settings.pagecache = ncfg.pagecache;
  settings.image = settings.image || ncfg.image;
  writeNeo4jSettings(root, settings);

  if (method === 'docker' && memChanged && !fresh) exec('docker', ['rm', '-f', settings.container], { timeout: 60000 });
  log(`Neo4j: starting (${method === 'docker' ? `Docker, ${settings.image}` : 'installed server'}) on 127.0.0.1:${settings.ports.http}. The password is saved in .lightsout/secrets/neo4j.json (not shown).`);
  let started = method === 'docker' ? dockerUp(settings, { exec, root }) : nativeUp(settings, { exec, bins, platform });
  if (!started.ok) {
    const line = `Neo4j did not start: ${started.error}. The harness keeps working on graph.json.`;
    log(line);
    markDown(root, 'start');
    return { ok: false, method, line };
  }
  let ready = await waitReady(settings, { fetchImpl, timeoutMs: waitMs, poll });
  if (!ready.ok && ready.auth) {
    // The saved password doesn't match the database (the secrets file was lost or replaced).
    // The graph is rebuilt from the code anyway, so start this repo's Neo4j over with a new password.
    log('Neo4j: the saved password no longer matches, so the harness is starting its database over (it is rebuilt from your code).');
    settings.password = generatePassword();
    writeNeo4jSettings(root, settings);
    if (method === 'docker') {
      dockerRemove(settings, exec);
      started = dockerUp(settings, { exec, root });
    } else {
      exec(bins.neo4j, ['stop'], { env: { ...process.env, NEO4J_CONF: path.join(settings.home, 'conf') }, timeout: 120000, shell: platform === 'win32' });
      fs.rmSync(settings.home, { recursive: true, force: true });
      started = nativeUp(settings, { exec, bins, platform });
    }
    ready = started.ok ? await waitReady(settings, { fetchImpl, timeoutMs: waitMs, poll }) : { ok: false, error: started.error };
  }
  if (!ready.ok) {
    const line = `Neo4j did not answer: ${ready.error || 'unknown'}. The harness keeps working on graph.json. Try again: npx lightsout-harness graph up`;
    log(line);
    markDown(root, 'start');
    return { ok: false, method, line };
  }
  markUp(root);
  const browser = `http://127.0.0.1:${settings.ports.http}/browser/`;
  log(`Neo4j: up. Browse it at ${browser} (user neo4j; the password is in .lightsout/secrets/neo4j.json).`);
  return { ok: true, method, url: settings.url, browser, client: ready.client };
}

/** Stop this repo's Neo4j. The data stays; `graph up` starts it again. */
export function graphDown(root, { exec = defaultExec, onPath, platform = process.platform, log = console.log } = {}) {
  const s = readNeo4jSettings(root);
  if (!s || !s.method) {
    log('Neo4j: not set up for this repo. Nothing to stop.');
    return { ok: true, stopped: false };
  }
  if (s.method === 'docker') {
    const r = exec('docker', ['stop', s.container], { timeout: 120000 });
    log(r.status === 0 ? 'Neo4j: stopped. Your graph is kept; start it again with: npx lightsout-harness graph up' : 'Neo4j: Docker could not stop the container (it may already be stopped).');
    return { ok: true, stopped: r.status === 0 };
  }
  const bins = findNeo4jBin({ platform, onPath });
  const pidFile = path.join(s.home, 'run', 'lightsout.pid');
  if (platform === 'win32' && fs.existsSync(pidFile)) {
    exec('taskkill', ['/pid', fs.readFileSync(pidFile, 'utf8').trim(), '/T', '/F'], { timeout: 60000 });
    fs.rmSync(pidFile, { force: true });
  } else if (bins) exec(bins.neo4j, ['stop'], { env: { ...process.env, NEO4J_CONF: path.join(s.home, 'conf') }, timeout: 120000 });
  log('Neo4j: stopped. Your graph is kept; start it again with: npx lightsout-harness graph up');
  return { ok: true, stopped: true };
}

/** Where Neo4j stands for this repo. Never shows the password. */
export async function graphStatus(root, { fetchImpl, log = console.log } = {}) {
  const s = readNeo4jSettings(root);
  if (!s) {
    const line = 'Neo4j: not set up for this repo (the harness uses .lightsout/graph.json). Set it up with: npx lightsout-harness graph up';
    log(line);
    return { ok: false, setUp: false, running: false, line };
  }
  const client = createClient({ url: s.url, user: s.user, password: s.password, database: s.database, timeoutMs: 3000, fetchImpl });
  let running = false;
  let counts = null;
  let error = null;
  try {
    const r = await client.run('OPTIONAL MATCH (f:File) WITH count(f) AS files OPTIONAL MATCH (s:Symbol) WITH files, count(s) AS symbols OPTIONAL MATCH (m:LightsoutMeta {key: "sync"}) RETURN files, symbols, m.at AS syncedAt');
    running = true;
    counts = r.rows[0] || { files: 0, symbols: 0, syncedAt: null };
  } catch (err) {
    error = err.message;
  }
  const sync = readJson(path.join(root, '.lightsout', 'state', 'graph-sync.json'), null);
  log(`Neo4j: ${running ? 'up' : 'not answering'} · ${s.method || 'not started'} · ${s.url}`);
  if (running) log(`  Neo4j Browser: ${s.url}/browser/  (user neo4j; saved queries: npx lightsout-harness graph queries)`);
  if (running) log(`  graph: ${counts.files} files, ${counts.symbols} symbols · last sync ${counts.syncedAt || 'never'}`);
  else log(`  ${error || ''} Start it with: npx lightsout-harness graph up`.trim());
  if (sync) log(`  last sync run: ${sync.at} (${sync.backend}${sync.partial ? ', partial: more next time' : ''})`);
  log('  password: saved in .lightsout/secrets/neo4j.json (not shown)');
  return { ok: running, setUp: true, running, method: s.method, url: s.url, counts, error };
}
