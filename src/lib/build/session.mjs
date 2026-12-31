// One Claude session for a build phase, on either engine (the Agent SDK in-process, or `claude -p`).
// Every call is a fresh session: the build's memory is on disk, not in a conversation.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { callClaude } from '../../run.mjs';
import { buildSdkOptions, callSdk } from '../sdk-engine.mjs';
import { redact } from '../../../harness/hooks/lib/redact.mjs';
import { buildPaths } from './state.mjs';

/**
 * Make the session runner for a build.
 * engine: { name: 'sdk' | 'cli', sdk }, features: claudeFeatures(bin) for the CLI.
 * Returns run(stage, { role, model, prompt, timeoutMs, budgetUsd, schema, feature }) ->
 *   { ok, killed, aborted, text, structured, costUsd, sessionId, seconds, stderr }
 */
export function sessionRunner({ root, cfg, engine, bin, features, baseEnv, settingsFile, permissionMode, agents, signal, onSession }) {
  let n = 0;
  return async function runSession(stage, { role, model, prompt, timeoutMs, budgetUsd, schema = null, feature = null }) {
    n++;
    const env = {
      ...baseEnv,
      LIGHTSOUT_RUN: '1',
      LIGHTSOUT_BUILD: '1',
      LIGHTSOUT_BUILD_ROLE: role,
      LIGHTSOUT_BUILD_STAGE: stage,
      LIGHTSOUT_BUILD_FEATURE: feature || ''
    };
    const sessionId = crypto.randomUUID();
    const budget = Math.max(0.01, budgetUsd);
    const t0 = Date.now();
    let r;
    if (engine.name === 'sdk') {
      const options = buildSdkOptions({ root, cfg, model, permissionMode, settingsFile, env: { ...env, CLAUDE_AGENT_SDK_CLIENT_APP: env.CLAUDE_AGENT_SDK_CLIENT_APP || 'lightsout-harness' }, budgetUsd: budget, sessionId, agents, buildRole: role, schema });
      r = await callSdk({ sdk: engine.sdk, prompt, options, timeoutMs, signal });
    } else {
      const args = ['-p', '--output-format', 'json', '--model', model, '--permission-mode', permissionMode];
      if (features.permissionPrompts) args.push('--permission-prompts', 'none');
      if (features.settings) args.push('--settings', settingsFile);
      if (features.maxBudget) args.push('--max-budget-usd', budget.toFixed(2));
      if (features.sessionId) args.push('--session-id', sessionId);
      // Windows' shell quoting cannot carry a JSON schema safely; the reply parser covers it there.
      if (schema && features.jsonSchema && process.platform !== 'win32') args.push('--json-schema', JSON.stringify(schema));
      r = await callClaude({ bin, args, prompt, cwd: root, env, timeoutMs, signal });
    }
    const res = r.result || {};
    const out = {
      stage,
      role,
      feature,
      model,
      ok: !!r.ok && !res.is_error,
      killed: !!r.killed,
      aborted: !!r.aborted,
      code: r.code,
      text: typeof res.result === 'string' ? res.result : '',
      structured: res.structured_output !== undefined ? res.structured_output : null,
      costUsd: Number(res.total_cost_usd || 0),
      sessionId: res.session_id || null,
      seconds: Math.round((Date.now() - t0) / 1000),
      stderr: r.stderr || ''
    };
    try {
      const logs = buildPaths(root).logs;
      fs.mkdirSync(logs, { recursive: true });
      const name = `${String(n).padStart(3, '0')}-${stage}${feature ? `-${feature}` : ''}-${Date.now().toString(36)}.txt`;
      const body = `${out.text}\n${out.structured ? `\n--- structured ---\n${JSON.stringify(out.structured, null, 2)}\n` : ''}\n--- stderr ---\n${out.stderr}`;
      fs.writeFileSync(path.join(logs, name), redact(body));
      out.log = name;
    } catch {
      // logs are for people only
    }
    if (onSession) onSession(out);
    return out;
  };
}
