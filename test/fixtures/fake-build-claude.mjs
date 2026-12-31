#!/usr/bin/env node
// The `claude -p` stand-in for `lightsout-harness build` tests on the CLI engine. The scenario comes
// from FAKE_BUILD (JSON). Tool calls it wants to try go through the repo's installed guard hook,
// exactly as Claude Code would run it.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { play } from './fake-build.mjs';

const argv = process.argv.slice(2);
if (argv.includes('--version')) {
  console.log('9.9.9 (Claude Code, fake build)');
  process.exit(0);
}
if (argv.includes('--help')) {
  console.log('--permission-prompts --max-budget-usd --session-id --resume --model --settings --json-schema');
  process.exit(0);
}
const chunks = [];
for await (const c of process.stdin) chunks.push(c);
const prompt = Buffer.concat(chunks).toString('utf8');
const cwd = process.cwd();
const scenario = JSON.parse(process.env.FAKE_BUILD || '{}');
const sid = argv.includes('--session-id') ? argv[argv.indexOf('--session-id') + 1] : 'fake';
const hook = path.join(cwd, '.claude', 'lightsout', 'hooks', 'guard.mjs');
const askGuard = async (tool_name, tool_input) => {
  if (!fs.existsSync(hook)) return 'allow';
  const r = spawnSync(process.execPath, [hook], { cwd, input: JSON.stringify({ tool_name, tool_input, cwd }), encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: cwd } });
  try {
    return JSON.parse(r.stdout).hookSpecificOutput.permissionDecision;
  } catch {
    return 'allow';
  }
};
const model = argv[argv.indexOf('--model') + 1];
const r = await play(scenario, { cwd, prompt, env: process.env, model, wantsStructured: argv.includes('--json-schema'), askGuard });
if (r.hang) await new Promise(() => setInterval(() => {}, 1000));
console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: Number(r.cost ?? 0.05), session_id: sid, result: r.text, ...(r.structured ? { structured_output: r.structured } : {}) }));
