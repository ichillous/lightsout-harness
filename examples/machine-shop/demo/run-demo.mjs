#!/usr/bin/env node
// Run the demo: start the ERP app and its MCP ops server, then a scripted day in the plant over MCP.
//   node demo/run-demo.mjs           # run the day, then stop everything
//   node demo/run-demo.mjs --serve   # run the day, then keep the dashboard open until Ctrl+C
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { startApp, stopChild, hasExited } from './processes.mjs';
import { connectMcp } from './mcp-client.mjs';
import { runDay } from './day.mjs';

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * dir: the demo folder (with app/, ops/mcp/ and erp.config.json). Starts from fresh demo data
 * unless keepData. Resolves { ok, result, error, url, pids, exited }. Every process it starts is stopped
 * before it resolves, unless serve is on (then on Ctrl+C or when stop() is called).
 */
export async function runDemo({ dir = HERE, log = console.log, serve = false, keepData = false, waitForStop } = {}) {
  const dataFile = path.join(dir, 'data', 'erp.json');
  if (!keepData) fs.rmSync(dataFile, { force: true });
  // A fresh token for this run only, so nothing else on the computer can call the app. Never printed.
  // With --serve the dashboard has no way to send it, so the app listens on 127.0.0.1 with no token.
  const token = serve ? '' : crypto.randomBytes(24).toString('hex');
  let app = null;
  let mcp = null;
  const pids = {};
  const children = {};
  // Filled in after every child is stopped. A child's own exit state is the reliable check:
  // a PID can be handed to a new process right away (Windows reuses them quickly).
  const exited = {};
  const stopAll = async () => {
    if (mcp) await mcp.close();
    if (app) await stopChild(app.child);
  };
  const onSignal = () => stopAll().then(() => process.exit(130));
  process.once('SIGINT', onSignal);
  try {
    app = await startApp({ cwd: dir, env: { ERP_DATA: dataFile, ERP_API_TOKEN: token, ERP_SEED: 'demo' } });
    pids.app = app.child.pid;
    children.app = app.child;
    mcp = await connectMcp({ server: path.join('ops', 'mcp', 'server.mjs'), cwd: dir, env: { OPS_ADAPTER: 'http', OPS_API_URL: `${app.url}/api`, OPS_API_TOKEN: token } });
    pids.mcp = mcp.child.pid;
    children.mcp = mcp.child;
    log(`The ERP is running at ${app.url} and Claude's MCP ops server is connected (${mcp.tools.length} tools).`);
    log('A day in the plant, done only through the MCP tools:');
    log('');
    const result = await runDay({ call: mcp.call, log });
    log('');
    await mcp.close();
    mcp = null;
    if (serve) {
      log(`Dashboard: ${app.url}/  (press Ctrl+C to stop)`);
      await (waitForStop ? waitForStop() : new Promise(() => {}));
    }
    return { ok: true, result, url: app.url, pids, exited };
  } catch (err) {
    return { ok: false, error: err.message, url: app && app.url, pids, exited };
  } finally {
    await stopAll();
    for (const [name, child] of Object.entries(children)) exited[name] = hasExited(child);
    process.removeListener('SIGINT', onSignal);
  }
}

function isMain() {
  try {
    return !!process.argv[1] && fs.realpathSync(path.resolve(process.argv[1])) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  const r = await runDemo({ serve: process.argv.includes('--serve') });
  if (r.ok) console.log(`Done: ${r.result.changes} changes by Claude over MCP, ${r.result.steps} tool calls. Everything is stopped.`);
  else console.error(`The demo stopped: ${r.error}`);
  process.exit(r.ok ? 0 : 1);
}
