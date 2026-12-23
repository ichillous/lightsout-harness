#!/usr/bin/env node
// UserPromptSubmit: hand Claude a small slice of all four dimensions before it thinks.
// Reads Neo4j when it is up (under a strict time budget), else .lightsout/graph.json.
import { runHook, loadConfig } from './lib/common.mjs';
import { buildContextAsync } from './lib/context.mjs';

await runHook('retrieve-context', async (input, root) => {
  const prompt = String(input.prompt || '');
  if (!prompt.trim()) return;
  const cfg = loadConfig(root);
  const text = await buildContextAsync(root, prompt, cfg);
  if (text) process.stdout.write(text + '\n');
});
