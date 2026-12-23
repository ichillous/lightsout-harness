#!/usr/bin/env node
// MCP smoke check: starts the ops server, does the handshake, lists the tools, pings, and stops.
// Calls no tool, so it never touches the app's data.
//   node smoke.mjs [path/to/server.mjs] [--expect list_items,get_stock,...]
// Exit 0 when the server answers correctly, 1 otherwise.
import path from 'node:path';
import { spawn } from 'node:child_process';

const argv = process.argv.slice(2);
const expectAt = argv.indexOf('--expect');
const expected = expectAt >= 0 ? String(argv[expectAt + 1] || '').split(',').map((s) => s.trim()).filter(Boolean) : [];
const serverArg = argv.find((a, i) => !a.startsWith('--') && (expectAt < 0 || i !== expectAt + 1)) || path.join('ops', 'mcp', 'server.mjs');
const server = path.resolve(serverArg);
const TIMEOUT_MS = Number(process.env.LIGHTSOUT_SMOKE_TIMEOUT_MS) || 20000;

function fail(msg) {
  console.error(`mcp-smoke: FAIL ${msg}`);
  process.exit(1);
}

const child = spawn(process.execPath, [server], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
let stderr = '';
child.stderr.on('data', (d) => (stderr = (stderr + d).slice(-4000)));
const waiting = new Map();
let buf = '';
child.stdout.on('data', (d) => {
  buf += d.toString();
  let nl;
  while ((nl = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, nl).replace(/\r$/, '');
    buf = buf.slice(nl + 1);
    if (!line.trim()) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      fail(`the server wrote something that is not JSON to stdout: ${line.slice(0, 120)}`);
    }
    const w = waiting.get(msg.id);
    if (w) {
      waiting.delete(msg.id);
      w(msg);
    }
  }
});
child.on('exit', (code) => {
  if (waiting.size) fail(`the server stopped (exit ${code}) before answering.\n${stderr.trim()}`);
});
child.on('error', (err) => fail(`could not start ${server}: ${err.message}`));
child.stdin.on('error', () => {}); // the server may exit before it reads; the exit handler reports it

let nextId = 1;
function rpc(method, params) {
  const id = nextId++;
  return new Promise((resolve) => {
    waiting.set(id, resolve);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
}

const timer = setTimeout(() => fail(`no answer within ${TIMEOUT_MS / 1000} s.\n${stderr.trim()}`), TIMEOUT_MS);

const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'lightsout-smoke', version: '1' } });
if (init.error || !init.result || typeof init.result.protocolVersion !== 'string' || !init.result.serverInfo || !init.result.capabilities || !init.result.capabilities.tools) fail(`bad initialize answer: ${JSON.stringify(init).slice(0, 300)}`);
child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);

const list = await rpc('tools/list', {});
const tools = (list.result && list.result.tools) || [];
if (list.error || !tools.length) fail(`tools/list returned no tools: ${JSON.stringify(list).slice(0, 300)}`);
for (const t of tools) {
  if (!t.name || !t.inputSchema || t.inputSchema.type !== 'object') fail(`tool ${t.name || '(no name)'} needs a name and an object inputSchema.`);
  const write = t.annotations && t.annotations.readOnlyHint === false;
  if (write && !(t.inputSchema.required || []).includes('reason')) fail(`write tool ${t.name} must require a "reason".`);
}
const names = tools.map((t) => t.name);
const missing = expected.filter((n) => !names.includes(n));
if (missing.length) fail(`missing tools: ${missing.join(', ')}`);

const pong = await rpc('ping');
if (pong.error || !pong.result) fail('ping got no answer.');

clearTimeout(timer);
child.stdin.end();
child.kill();
console.log(`mcp-smoke: ok (${names.length} tools, protocol ${init.result.protocolVersion})`);
process.exit(0);
