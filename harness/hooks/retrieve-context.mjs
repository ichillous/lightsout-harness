#!/usr/bin/env node
// UserPromptSubmit: hand Claude a small slice of all four dimensions before it thinks.
import { runHook, loadConfig } from './lib/common.mjs';
import { buildContext } from './lib/context.mjs';

await runHook('retrieve-context', async (input, root) => {
  const prompt = String(input.prompt || '');
  if (!prompt.trim()) return;
  const cfg = loadConfig(root);
  const text = buildContext(root, prompt, cfg);
  if (text) process.stdout.write(text + '\n');
});
