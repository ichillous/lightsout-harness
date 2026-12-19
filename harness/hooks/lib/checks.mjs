// Runs the project's checks (tests, lint, build). The harness owns the verdict, not the model.
import { spawn } from 'node:child_process';
import { redact } from './redact.mjs';

export function tail(text, lines = 40) {
  const all = String(text || '').replace(/\r\n/g, '\n').split('\n');
  return all.slice(-lines).join('\n').trim();
}

/** Kill a process and everything it started, on every OS. */
export function killTree(child) {
  if (!child || child.exitCode !== null) return;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } else {
      process.kill(-child.pid, 'SIGKILL');
    }
  } catch {
    try {
      child.kill('SIGKILL');
    } catch {
      // already gone
    }
  }
}

export function runCommand(cmd, { cwd, env, timeoutSec = 600 } = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(cmd, {
      cwd,
      env: env || process.env,
      shell: true,
      windowsHide: true,
      detached: process.platform !== 'win32'
    });
    let out = '';
    const add = (d) => {
      out += d.toString();
      if (out.length > 2_000_000) out = out.slice(-1_000_000);
    };
    child.stdout.on('data', add);
    child.stderr.on('data', add);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, timeoutSec * 1000);
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ code: 127, output: String(err.message), timedOut: false, ms: Date.now() - started });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: timedOut ? 124 : code ?? 1, output: out, timedOut, ms: Date.now() - started });
    });
  });
}

/**
 * Run each check in order. A check whose `needsEnv` variables are missing is skipped
 * (it needs a service, not a code fix) and does not count as a failure.
 */
export async function runChecks(checks, { cwd, timeoutSec = 600, env } = {}) {
  const results = [];
  for (const c of checks || []) {
    const missing = (c.needsEnv || []).filter((k) => !(env || process.env)[k]);
    if (missing.length) {
      results.push({ name: c.name, cmd: c.cmd, skipped: true, reason: `needs ${missing.join(', ')}`, ok: true });
      continue;
    }
    const r = await runCommand(c.cmd, { cwd, env, timeoutSec: c.timeoutSec || timeoutSec });
    results.push({
      name: c.name,
      cmd: c.cmd,
      ok: r.code === 0,
      code: r.code,
      timedOut: r.timedOut,
      ms: r.ms,
      tail: redact(tail(r.output))
    });
  }
  const required = results.filter((r) => !r.skipped && (checks.find((c) => c.name === r.name)?.required !== false));
  return { ok: required.every((r) => r.ok), results };
}

export function summarizeFailures(results) {
  return results
    .filter((r) => !r.ok)
    .map((r) => `### ${r.name} failed (exit ${r.code}${r.timedOut ? ', timed out' : ''})\n$ ${r.cmd}\n${r.tail || '(no output)'}`)
    .join('\n\n');
}

const SKIP_MARKERS = [
  /\b(?:it|test|describe)\.(?:skip|todo)\s*\(/,
  /\bx(?:it|describe|test)\s*\(/,
  /@(?:Disabled|Ignore)\b/,
  /@pytest\.mark\.(?:skip|xfail)\b/,
  /\bt\.Skip(?:Now|f)?\s*\(/,
  /#\[ignore\]/,
  /\bpending\s*\(/
];

/** Count skip markers in added lines of a unified diff. Used to stop "green by skipping". */
export function countAddedSkips(diff) {
  let n = 0;
  for (const line of String(diff || '').split('\n')) {
    if (!line.startsWith('+') || line.startsWith('+++')) continue;
    if (SKIP_MARKERS.some((re) => re.test(line))) n++;
  }
  return n;
}
