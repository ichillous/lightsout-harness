// The edit hook's queue: changed files wait here until the background worker syncs them.
// Appends are line-based so two hooks can't clobber each other; the worker takes the whole queue
// with one rename, so nothing is lost or synced twice.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { CONFIG_DIR, readJson } from './common.mjs';

export const STALE_LOCK_MS = 10 * 60_000;

const stateFile = (root, name) => path.join(root, CONFIG_DIR, 'state', name);
export const queuePath = (root) => stateFile(root, 'graph-queue.txt');
export const lockPath = (root) => stateFile(root, 'graph-worker.lock');

/** Add changed files (paths relative to the repo, or absolute inside it) to the queue. */
export function enqueue(root, files) {
  const rels = [];
  for (const f of files) {
    if (!f) continue;
    let rel = path.isAbsolute(f) ? path.relative(root, f) : f;
    rel = rel.split(path.sep).join('/');
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue;
    rels.push(rel);
  }
  if (!rels.length) return 0;
  fs.mkdirSync(path.dirname(queuePath(root)), { recursive: true });
  fs.appendFileSync(queuePath(root), rels.join('\n') + '\n');
  return rels.length;
}

/** Take everything queued so far. Returns unique paths. */
export function takeQueue(root) {
  const q = queuePath(root);
  const taking = `${q}.${process.pid}.${Date.now()}`;
  try {
    fs.renameSync(q, taking);
  } catch {
    return [];
  }
  let text = '';
  try {
    text = fs.readFileSync(taking, 'utf8');
  } finally {
    fs.rmSync(taking, { force: true });
  }
  return [...new Set(text.split('\n').map((l) => l.trim()).filter(Boolean))];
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

export function workerRunning(root, now = Date.now()) {
  const l = readJson(lockPath(root), null);
  return !!(l && l.pid && l.pid !== process.pid && now - (l.at || 0) < STALE_LOCK_MS && pidAlive(l.pid));
}

/** Start the background worker unless one is running. Never waits for it. */
export function spawnWorker(root, script, { all = false } = {}) {
  if (process.env.LIGHTSOUT_GRAPH_WORKER === '0' || workerRunning(root)) return false;
  try {
    const child = spawn(process.execPath, [script, root, ...(all ? ['--all'] : [])], { cwd: os.tmpdir(), detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env } });
    child.unref();
    return true;
  } catch {
    return false;
  }
}
