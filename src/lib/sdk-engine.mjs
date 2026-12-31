// The Agent SDK engine for `run`: drives Claude through @anthropic-ai/claude-agent-sdk instead of
// spawning `claude -p`. The SDK is optional. lightsout-harness has no install-time dependencies, so
// this file only imports it when a run asks for it, and the CLI engine stays the fallback.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { judge } from '../../harness/hooks/lib/guard.mjs';
import { withoutNested } from './env.mjs';

export const SDK_PACKAGE = '@anthropic-ai/claude-agent-sdk';
const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** The same tools the guard command hook watches (see hookEntries in merge.mjs). */
export const GUARD_MATCHER = 'Read|Edit|Write|MultiEdit|NotebookEdit|Grep|Glob|Bash|PowerShell';

/** Where to look for the SDK: next to lightsout-harness first, then in the repo being built. */
function resolveSdkEntry(root) {
  const bases = [path.join(PKG_ROOT, 'package.json')];
  if (root) bases.push(path.join(root, 'package.json'));
  for (const base of bases) {
    try {
      return createRequire(base).resolve(SDK_PACKAGE);
    } catch {
      // not installed there
    }
  }
  return null;
}

/** True when the SDK package can be found. Sync, so `doctor` can use it. */
export function sdkInstalled(root) {
  return !!resolveSdkEntry(root);
}

function sdkVersion(entry) {
  let dir = path.dirname(entry);
  for (let i = 0; i < 4; i++) {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
      if (pkg.name === SDK_PACKAGE) return pkg.version;
    } catch {
      // keep walking up
    }
    dir = path.dirname(dir);
  }
  return 'unknown';
}

/**
 * Load the SDK. `override` (tests) can be a module object or a path to one.
 * Returns { query, version } or null when the SDK is not installed or does not load.
 */
export async function loadSdk({ root, override } = {}) {
  try {
    if (override) {
      const mod = typeof override === 'string' ? await import(pathToFileURL(path.resolve(override)).href) : override;
      return typeof mod.query === 'function' ? { query: mod.query, version: mod.VERSION || 'test' } : null;
    }
    const entry = resolveSdkEntry(root);
    if (!entry) return null;
    const mod = await import(pathToFileURL(entry).href);
    return typeof mod.query === 'function' ? { query: mod.query, version: sdkVersion(entry) } : null;
  } catch {
    return null;
  }
}

/** Read one agent file: YAML-ish frontmatter (name, description, tools, model) and the prompt body. */
export function parseAgent(text) {
  const m = String(text).replace(/\r\n/g, '\n').match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) return null;
  const fm = {};
  for (const line of m[1].split('\n')) {
    const kv = line.match(/^([\w-]+):\s*(.*)$/);
    if (kv) fm[kv[1]] = kv[2].trim();
  }
  if (!fm.name || !fm.description) return null;
  const def = { description: fm.description, prompt: m[2].trim() };
  if (fm.tools) def.tools = fm.tools.split(',').map((t) => t.trim()).filter(Boolean);
  if (fm.model) def.model = fm.model;
  return { name: fm.name, def };
}

/**
 * The harness subagents as SDK agent definitions. Prefers the copies `init` installed in the repo
 * (they carry the --no-fable choice), and falls back to the package's own harness/agents.
 */
export function harnessAgents(root, cfg) {
  const src = path.join(PKG_ROOT, 'harness', 'agents');
  const agents = {};
  let names = [];
  try {
    names = fs.readdirSync(src).filter((f) => f.endsWith('.md'));
  } catch {
    return agents;
  }
  for (const file of names.sort()) {
    const installed = root ? path.join(root, '.claude', 'agents', file) : null;
    let text;
    try {
      text = fs.readFileSync(installed && fs.existsSync(installed) ? installed : path.join(src, file), 'utf8');
    } catch {
      continue;
    }
    const a = parseAgent(text);
    if (!a) continue;
    // Same rule as init: the oracle follows models.oracle (fable), or its fallback (opus) without Fable.
    if (a.name === 'lightsout-oracle' && cfg && cfg.models && cfg.models.oracle && a.def.model === 'fable' && cfg.models.oracle !== 'fable') a.def.model = cfg.models.oracle;
    agents[a.name] = a.def;
  }
  return agents;
}

/** The guard as an in-process PreToolUse hook. The command hook from the settings file runs too. */
export function guardHook(cfg, { buildRole = null } = {}) {
  return async (input) => {
    const verdict = judge(input && input.tool_name, (input && input.tool_input) || {}, {
      secrets: cfg.secrets,
      protect: cfg.protect,
      baseBranch: cfg.baseBranch,
      runMode: true,
      buildRole,
      hideAcceptance: !!(cfg.build && cfg.build.hideAcceptance)
    });
    if (verdict.decision !== 'deny') return {};
    return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: verdict.reason } };
  };
}

/** Options for one SDK query. Pure, so tests can check it. */
export function buildSdkOptions({ root, cfg, model, permissionMode, settingsFile, env, budgetUsd, resume, sessionId, agents, abortController, onStderr, buildRole = null, schema = null }) {
  const options = {
    cwd: root,
    model,
    // Claude Code's own system prompt, as `claude -p` uses.
    systemPrompt: { type: 'preset', preset: 'claude_code' },
    permissionMode,
    // Nobody is watching: anything that would ask a person is denied at once, never waits.
    permissionPrompts: 'none',
    // Same hooks and secret-deny rules the CLI engine passes with --settings.
    settings: settingsFile,
    hooks: { PreToolUse: [{ matcher: GUARD_MATCHER, hooks: [guardHook(cfg, { buildRole })] }] },
    agents,
    // Replaces the environment entirely, so only the scrubbed variables reach Claude, and never the
    // parent session's own (CLAUDECODE and the like), so a build can start from inside Claude Code.
    env: withoutNested(env || process.env),
    maxBudgetUsd: Number(Math.max(0.01, budgetUsd).toFixed(2)),
    abortController,
    stderr: onStderr
  };
  if (permissionMode === 'bypassPermissions') options.allowDangerouslySkipPermissions = true;
  // A structured answer (the build's spec, review and audit phases). The result then carries structured_output.
  if (schema) options.outputFormat = { type: 'json_schema', schema };
  if (resume) options.resume = resume;
  else if (sessionId) options.sessionId = sessionId;
  return options;
}

/**
 * Run one SDK query and return the same shape as the CLI engine's callClaude:
 * { ok, killed, code, result, stderr }. `result` is the SDK's result message, which has the same
 * fields as `claude -p --output-format json` (total_cost_usd, session_id, is_error, result).
 */
export async function callSdk({ sdk, prompt, options, timeoutMs, signal }) {
  const controller = options.abortController || new AbortController();
  options.abortController = controller;
  let stderr = '';
  const userStderr = options.stderr;
  options.stderr = (d) => {
    stderr += String(d);
    if (stderr.length > 200000) stderr = stderr.slice(-100000);
    if (userStderr) userStderr(d);
  };
  let killed = false;
  const timer = setTimeout(() => {
    killed = true;
    controller.abort();
  }, Math.max(1000, timeoutMs));
  // A caller's abort (Ctrl-C during a build) stops the query too.
  let aborted = false;
  const onAbort = () => {
    aborted = true;
    controller.abort();
  };
  if (signal) {
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  let result = null;
  let sessionId = null;
  try {
    const stream = sdk.query({ prompt, options });
    for await (const msg of stream) {
      if (!msg || typeof msg !== 'object') continue;
      if (msg.session_id) sessionId = msg.session_id;
      if (msg.type === 'result') result = msg;
      if (killed || aborted) break;
    }
  } catch (err) {
    if (!killed && !aborted) stderr += `${stderr ? '\n' : ''}${err && err.message ? err.message : String(err)}`;
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
  if (result && !result.session_id && sessionId) result = { ...result, session_id: sessionId };
  if (!result && sessionId) result = { session_id: sessionId, total_cost_usd: 0, is_error: true, result: '' };
  const ok = !killed && !aborted && !!result && !result.is_error && (result.subtype === undefined || result.subtype === 'success');
  return { ok, killed, aborted, code: killed ? 124 : aborted ? 130 : ok ? 0 : 1, result, stderr };
}
