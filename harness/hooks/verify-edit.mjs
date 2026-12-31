#!/usr/bin/env node
// PostToolUse (Edit, Write, MultiEdit): the grounding check. Reads the file as written and flags imports
// of files or packages that don't exist, named imports the target doesn't define, and calls of names
// nothing defines or imports. Flags go back to Claude right away and stay open (in .lightsout/state/flags/)
// until the code is fixed; the done gate fails while any is open. Errors in the checker never block.
import fs from 'node:fs';
import path from 'node:path';
import { runHook, loadConfig } from './lib/common.mjs';
import { groundable, groundingConfig, symbolHomes } from './lib/grounding.mjs';
import { checkFile, addedText, relevantFlags, readFlags, saveFlags, formatFlags } from './lib/verify.mjs';

await runHook('verify-edit', async (input, root) => {
  const cfg = loadConfig(root);
  const g = groundingConfig(cfg);
  if (!g.enabled || !g.checkEdits) return;
  const t = input.tool_input || {};
  const rel = groundable(root, t.file_path);
  if (!rel) return;
  let text;
  try {
    text = fs.readFileSync(path.join(root, rel), 'utf8');
  } catch {
    saveFlags(root, rel, []); // the file is gone: nothing left to flag
    return;
  }
  const previous = readFlags(root, rel);
  const flags = relevantFlags(checkFile(root, rel, text), addedText(input.tool_name, t), previous);
  saveFlags(root, rel, flags);
  if (!flags.length) return;
  const hints = await symbolHomes(root, flags.filter((f) => f.kind === 'undefined-call' || f.kind === 'missing-export').map((f) => f.name), cfg);
  process.stdout.write(JSON.stringify({ decision: 'block', reason: formatFlags(flags, { hints, root }) }));
});
