#!/usr/bin/env node
// PreToolUse: blocks secrets, force-pushes to shared branches, root deletes,
// and (during a run) any edit to the factory's own checks, caps or hooks.
import { runHook, loadConfig } from './lib/common.mjs';
import { judge } from './lib/guard.mjs';

await runHook('guard', async (input, root) => {
  const cfg = loadConfig(root);
  const verdict = judge(input.tool_name, input.tool_input || {}, {
    secrets: cfg.secrets,
    protect: cfg.protect,
    baseBranch: cfg.baseBranch,
    runMode: process.env.LIGHTSOUT_RUN === '1'
  });
  if (verdict.decision === 'deny') {
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason: verdict.reason
        }
      })
    );
  }
});
