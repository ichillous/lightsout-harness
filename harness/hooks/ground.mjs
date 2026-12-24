#!/usr/bin/env node
// PreToolUse (Edit, Write, MultiEdit): before Claude changes a code file, hand it the real map of that
// file from the code graph: what it defines, who uses which of its names, what it imports, which tests
// cover it. Also checks the proposed text for imports and calls of things that don't exist, so Claude can
// fix them before writing. Neo4j first (strict time budget), else graph.json. Never blocks; fails open.
import { runHook, loadConfig } from './lib/common.mjs';
import { ground, renderGrounding, groundable, groundingConfig } from './lib/grounding.mjs';
import { checkFile, proposedText, addedText, relevantFlags } from './lib/verify.mjs';

await runHook('ground', async (input, root) => {
  const cfg = loadConfig(root);
  const g = groundingConfig(cfg);
  if (!g.enabled) return;
  const t = input.tool_input || {};
  const rel = groundable(root, t.file_path);
  if (!rel) return;
  const map = await ground(root, rel, cfg);
  let preFlags = [];
  if (g.checkEdits) {
    try {
      const text = proposedText(root, input.tool_name, t);
      if (text !== null) preFlags = relevantFlags(checkFile(root, rel, text), addedText(input.tool_name, t));
    } catch {
      preFlags = [];
    }
  }
  const text = renderGrounding(map || (preFlags.length ? { file: rel, source: 'checker', known: false, siblings: [] } : null), { preFlags });
  if (!text) return;
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: text } }));
});
