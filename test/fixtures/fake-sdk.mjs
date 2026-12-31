// A stand-in for @anthropic-ai/claude-agent-sdk so the SDK engine can be tested with no network
// and no API key. It mirrors fake-claude.mjs: FAKE_SCENARIO picks the behavior
// (green, fix-on-2, never, hang, tamper, skip, propose, error, throw).
// Every call is recorded in .lightsout/state/fake-sdk-calls.json with the options it got.
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

export const VERSION = '0.3.0-fake';

async function askGuard(options, tool_name, tool_input) {
  const groups = (options.hooks && options.hooks.PreToolUse) || [];
  for (const g of groups) {
    if (g.matcher && !new RegExp(`^(?:${g.matcher})$`).test(tool_name)) continue;
    for (const h of g.hooks) {
      const out = await h({ hook_event_name: 'PreToolUse', tool_name, tool_input, session_id: 's', cwd: options.cwd }, 'tool-1', { signal: new AbortController().signal });
      const d = out && out.hookSpecificOutput && out.hookSpecificOutput.permissionDecision;
      if (d) return d;
    }
  }
  return 'allow';
}

export async function* query({ prompt, options = {} }) {
  // Real Claude Code refuses to start inside another session when it inherits CLAUDECODE. So does this.
  if (options.env && options.env.CLAUDECODE) throw new Error('Claude Code process exited with code 1: Claude Code cannot be launched inside another Claude Code session.');
  const cwd = options.cwd;
  const scenario = process.env.FAKE_SCENARIO || 'green';
  const callsFile = path.join(cwd, '.lightsout', 'state', 'fake-sdk-calls.json');
  fs.mkdirSync(path.dirname(callsFile), { recursive: true });
  const calls = fs.existsSync(callsFile) ? JSON.parse(fs.readFileSync(callsFile, 'utf8')) : [];
  const stage = prompt.includes('planning stage') ? 'plan' : prompt.includes('ship it with the lightsout-ship skill') ? 'ship' : 'build';
  const sessionId = options.resume || options.sessionId || 'fake-session';
  calls.push({
    stage,
    blueprint: (prompt.match(/\.claude\/lightsout\/blueprints\/\w+\/SKILL\.md/) || [null])[0],
    model: options.model,
    permissionMode: options.permissionMode,
    permissionPrompts: options.permissionPrompts,
    maxBudgetUsd: options.maxBudgetUsd,
    resume: options.resume || null,
    sessionId: options.sessionId || null,
    settings: options.settings,
    systemPrompt: options.systemPrompt,
    agents: Object.fromEntries(Object.entries(options.agents || {}).map(([k, v]) => [k, { model: v.model, tools: v.tools, hasPrompt: !!v.prompt }])),
    guard: {
      env: await askGuard(options, 'Read', { file_path: path.join(cwd, '.env') }),
      config: await askGuard(options, 'Write', { file_path: path.join(cwd, '.lightsout', 'config.json') }),
      test: await askGuard(options, 'Bash', { command: 'npm test' })
    },
    env: { LIGHTSOUT_RUN: options.env && options.env.LIGHTSOUT_RUN, SECRET_TOKEN: (options.env && options.env.SECRET_TOKEN) ?? null, CLAUDECODE: (options.env && options.env.CLAUDECODE) ?? null, PATH: !!(options.env && Object.keys(options.env).some((k) => k.toUpperCase() === 'PATH' && options.env[k])) }
  });
  fs.writeFileSync(callsFile, JSON.stringify(calls, null, 2));
  const buildCalls = calls.filter((c) => c.stage === 'build').length;

  yield { type: 'system', subtype: 'init', session_id: sessionId, model: options.model };

  const commit = (msg) => {
    execSync('git add -A', { cwd, stdio: 'ignore' });
    execSync(`git commit -q -m "${msg}" --no-verify`, { cwd, stdio: 'ignore' });
  };
  const makeGreen = () => {
    fs.writeFileSync(path.join(cwd, 'ok.txt'), 'ok\n');
    commit('feat: make it green');
  };

  if (stage === 'plan') {
    const m = prompt.match(/Write the plan to (\S+)/);
    if (m) {
      fs.mkdirSync(path.dirname(path.join(cwd, m[1])), { recursive: true });
      fs.writeFileSync(path.join(cwd, m[1]), '# Plan\n- Goal: make ok.txt exist\n');
    }
    const c = prompt.match(/Write (\S+proposed-checks\.json)/);
    if (c && scenario === 'propose') fs.writeFileSync(path.join(cwd, c[1]), JSON.stringify([{ name: 'test', cmd: 'node test.js' }]));
  } else if (stage === 'build') {
    if (scenario === 'hang') {
      const signal = options.abortController && options.abortController.signal;
      await new Promise((_, reject) => {
        const keep = setInterval(() => {}, 1000);
        const stop = () => {
          clearInterval(keep);
          reject(Object.assign(new Error('Claude Code process aborted by user'), { name: 'AbortError' }));
        };
        if (!signal) return;
        if (signal.aborted) stop();
        else signal.addEventListener('abort', stop, { once: true });
      });
    }
    if (scenario === 'throw') throw new Error('Claude Code process exited with code 1');
    if (scenario === 'green' || scenario === 'propose') makeGreen();
    if (scenario === 'fix-on-2' && buildCalls >= 2) makeGreen();
    if (scenario === 'tamper') {
      if (buildCalls === 1) {
        const cfgFile = path.join(cwd, '.lightsout', 'config.json');
        const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
        cfg.checks = [{ name: 'test', cmd: 'node -e 0' }];
        fs.writeFileSync(cfgFile, JSON.stringify(cfg));
      } else makeGreen();
    }
    if (scenario === 'skip') {
      if (buildCalls === 1) {
        fs.writeFileSync(path.join(cwd, 'extra.test.js'), "it.skip('hard case', () => {});\n");
        fs.writeFileSync(path.join(cwd, 'ok.txt'), 'ok\n');
        commit('test: skip the hard one');
      } else {
        fs.rmSync(path.join(cwd, 'extra.test.js'));
        commit('test: remove the skip');
      }
    }
  }

  const cost = Number(process.env.FAKE_COST || 0.1);
  if (scenario === 'error') {
    yield { type: 'result', subtype: 'error_during_execution', is_error: true, total_cost_usd: cost, session_id: sessionId, errors: ['boom'] };
    return;
  }
  yield { type: 'assistant', session_id: sessionId, message: { role: 'assistant', content: [{ type: 'text', text: `fake ${stage}` }] } };
  yield { type: 'result', subtype: 'success', is_error: false, total_cost_usd: cost, session_id: sessionId, result: `fake ${stage} done`, num_turns: 1 };
}
