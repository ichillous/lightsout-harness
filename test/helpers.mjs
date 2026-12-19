import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const FAKE_CLAUDE = `node "${path.join(ROOT, 'test', 'fixtures', 'fake-claude.mjs')}"`;

/** A throwaway git repo with the given files committed on main. */
export function makeRepo(files = {}, { remote } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lightsout-')));
  const g = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
  g('init', '-q');
  g('checkout', '-q', '-b', 'main');
  g('config', 'user.email', 'test@example.com');
  g('config', 'user.name', 'Test');
  g('config', 'commit.gpgsign', 'false');
  g('config', 'core.autocrlf', 'false');
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  if (remote) g('remote', 'add', 'origin', remote);
  g('add', '-A');
  g('commit', '-q', '-m', 'initial', '--allow-empty');
  return dir;
}

export function cleanup(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  } catch {
    // Windows can hold files briefly
  }
}

/** Run a hook script with JSON on stdin and return {code, stdout}. */
export function runHookScript(script, input, { cwd, env = {} } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script], { cwd, env: { ...process.env, CLAUDE_PROJECT_DIR: cwd, ...env }, windowsHide: true });
    let stdout = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.on('close', (code) => resolve({ code, stdout }));
    child.stdin.end(JSON.stringify(input));
  });
}

export const silent = () => {};

/** A small Node project whose single check passes only when ok.txt exists. */
export const DEMO_FILES = {
  'package.json': JSON.stringify({ name: 'demo', private: true, scripts: { test: 'node test.js' } }, null, 2),
  'test.js': "process.exit(require('fs').existsSync('ok.txt') ? 0 : 1);\n",
  'src/payments/client.js': 'export function chargeCard(amount) {\n  return amount;\n}\nexport class PaymentsClient {\n  charge(x) {\n    return chargeCard(x);\n  }\n}\n',
  'src/order.js': "import { PaymentsClient } from './payments/client.js';\nexport function placeOrder(o) {\n  return new PaymentsClient().charge(o.total);\n}\n",
  '.gitignore': '.env\n'
};
