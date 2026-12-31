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
    runMode: process.env.LIGHTSOUT_RUN === '1',
    // During `lightsout-harness build`, the session's role (builder, acceptance, spec, reviewer).
    buildRole: process.env.LIGHTSOUT_RUN === '1' ? process.env.LIGHTSOUT_BUILD_ROLE || null : null,
    hideAcceptance: !!(cfg.build && cfg.build.hideAcceptance)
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
