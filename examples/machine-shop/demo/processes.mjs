// Start and stop the demo's child processes the same way on macOS, Linux and Windows.
// Children are plain `node` processes (no shell), so stopping one never leaves a shell behind.
import { spawn } from 'node:child_process';

/** Wait for a child to exit, up to ms. Resolves { code, signal } or null on timeout. */
export function waitExit(child, ms) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve({ code: child.exitCode, signal: child.signalCode });
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
  });
}

/**
 * Stop a child: close its stdin first (the app and the MCP server both exit cleanly on that),
 * then kill it if it is still running. On Windows, taskkill /T also stops anything it started.
 */
export async function stopChild(child, { graceMs = 4000 } = {}) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return { forced: false };
  try {
    child.stdin.end();
  } catch {
    // stdin already closed
  }
  if (await waitExit(child, graceMs)) return { forced: false };
  if (process.platform === 'win32') {
    await new Promise((resolve) => {
      const k = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      k.on('exit', resolve);
      k.on('error', resolve);
    });
  } else child.kill('SIGKILL');
  await waitExit(child, graceMs);
  return { forced: true };
}

/** Has this child exited? Use this for children we started: their PIDs can be reused at once. */
export function hasExited(child) {
  return !!child && (child.exitCode !== null || child.signalCode !== null);
}

/** Is a process still running? Works on every OS, but a PID can be reused, so prefer hasExited for our own children. */
export function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

/** Start the ERP app on a free port and wait for its ready line. Resolves { child, url }. */
export function startApp({ cwd, env = {}, timeoutMs = 20000 }) {
  const child = spawn(process.execPath, ['app/server.mjs'], { cwd, env: { ...process.env, PORT: '0', ERP_EXIT_ON_STDIN_END: '1', ...env }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  child.stdin.on('error', () => {});
  let out = '';
  let err = '';
  child.stderr.on('data', (d) => (err = (err + d).slice(-4000)));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      stopChild(child);
      reject(new Error(`The ERP app did not start within ${timeoutMs / 1000} s. ${err.trim()}`));
    }, timeoutMs);
    child.stdout.on('data', (d) => {
      out += d;
      const m = /ERP ready at (http:\/\/\S+)/.exec(out);
      if (m) {
        clearTimeout(timer);
        resolve({ child, url: m[1] });
      }
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`The ERP app stopped (exit ${code}) before it was ready. ${err.trim()}`));
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
  });
}
