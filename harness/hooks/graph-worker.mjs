#!/usr/bin/env node
// Background graph worker: waits a moment for more edits (debounce), then brings graph.json up to date
// for the queued files and syncs them into Neo4j when it is up. Loops until the queue is empty.
// One worker per repo (lock file). Every failure is swallowed and logged: it must never get in the way.
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, writeJson, CONFIG_DIR } from './lib/common.mjs';
import { takeQueue, lockPath, workerRunning } from './lib/sync-queue.mjs';
import { syncAll } from './lib/graph-sync.mjs';

const root = process.argv[2];
const all = process.argv.includes('--all');
const debounce = Number(process.env.LIGHTSOUT_DEBOUNCE_MS ?? 1500);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  if (!root || !fs.existsSync(path.join(root, CONFIG_DIR))) return;
  if (workerRunning(root)) return;
  writeJson(lockPath(root), { pid: process.pid, at: Date.now() });
  try {
    const cfg = loadConfig(root);
    for (let i = 0; i < 100; i++) {
      await sleep(debounce);
      const files = takeQueue(root);
      if (i === 0 && all) {
        // Session start or round end: check every file (stat only for unchanged ones), resume partial work.
        await syncAll(root, cfg, { budgetMs: 60000, reason: 'session' });
        continue;
      }
      if (!files.length) break;
      writeJson(lockPath(root), { pid: process.pid, at: Date.now() });
      await syncAll(root, cfg, { only: files, budgetMs: 20000, reason: 'edit' });
    }
  } finally {
    fs.rmSync(lockPath(root), { force: true });
  }
}

main().catch((err) => {
  try {
    const log = path.join(root, CONFIG_DIR, 'state', 'hook-errors.log');
    fs.appendFileSync(log, `${new Date().toISOString()} graph-worker: ${err && err.stack ? err.stack : err}\n`);
  } catch {
    // ignore
  }
});
