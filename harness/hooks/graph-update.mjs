#!/usr/bin/env node
// PostToolUse (Edit, Write, MultiEdit, NotebookEdit): queue the changed file and wake the background
// graph worker. Returns at once and never blocks Claude; the worker batches edits that come close together.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runHook } from './lib/common.mjs';
import { enqueue, spawnWorker } from './lib/sync-queue.mjs';

const WORKER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'graph-worker.mjs');

await runHook('graph-update', async (input, root) => {
  const t = input.tool_input || {};
  const files = [t.file_path, t.path, t.notebook_path].filter(Boolean);
  if (!files.length) return;
  if (enqueue(root, files)) spawnWorker(root, WORKER);
});
