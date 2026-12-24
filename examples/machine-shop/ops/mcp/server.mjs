#!/usr/bin/env node
// The plant's MCP ops server: lets Claude run the ERP ("receive PO 1042", "what's late?").
// Zero dependencies. stdio transport, JSON-RPC 2.0, MCP protocol 2025-06-18 (also answers
// 2025-03-26 and 2024-11-05 clients). Logs go to stderr only; stdout carries MCP messages only.
//
//   node ops/mcp/server.mjs                      # talks to the app at OPS_API_URL (http adapter)
//   OPS_ADAPTER=memory node ops/mcp/server.mjs   # demo plant in memory
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { TOOLS, describeTool } from './tools.mjs';
import { validate } from './schema.mjs';
import { OpsError, loadAdapter, newRequestId } from './adapter.mjs';

export const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
export const SERVER_INFO = { name: 'lightsout-ops', title: 'Plant operations', version: '0.2.0' };
const SECRET_NAME = /(TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|PRIVATE|CREDENTIAL)/i;

const INSTRUCTIONS =
  'Runs the plant ERP. Read before you write: check stock, orders and whats_late first. ' +
  'Every write tool needs a short "reason" (why), and every write is saved in the audit log. ' +
  'If a tool returns an error, read it, fix the input, and try again; never guess IDs. ' +
  'connection_status says which outside hookups (carriers, printers, email) the owner has made; the rest are the owner\'s to make in the owner portal.';

/** Values to hide in anything the server sends or logs. */
export function secretValues(env = process.env) {
  return Object.entries(env)
    .filter(([k, v]) => SECRET_NAME.test(k) && typeof v === 'string' && v.length >= 4)
    .map(([, v]) => v);
}

export function redactor(secrets) {
  const list = [...new Set(secrets)].sort((a, b) => b.length - a.length);
  return (text) => {
    let out = String(text);
    for (const s of list) {
      out = out.split(s).join('[redacted]');
      const json = JSON.stringify(s).slice(1, -1);
      if (json !== s) out = out.split(json).join('[redacted]');
    }
    return out.replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/g, 'Bearer [redacted]');
  };
}

const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
const ok = (id, result) => ({ jsonrpc: '2.0', id, result });
const toolError = (text) => ({ content: [{ type: 'text', text }], isError: true });

/**
 * The protocol logic, without any I/O. handle(message) resolves to the response to send,
 * or null for notifications. It never throws.
 */
export function createServer({ adapter, tools = TOOLS, actor = 'mcp:ops', log = () => {}, redact = (s) => s } = {}) {
  const byName = new Map(tools.map((t) => [t.name, t]));
  const state = { initialized: false, protocolVersion: null };

  async function callTool(params) {
    const name = params && params.name;
    const tool = typeof name === 'string' ? byName.get(name) : null;
    if (!tool) return { error: [-32602, `Unknown tool: ${typeof name === 'string' ? name : '(no name)'}`] };
    const args = params.arguments === undefined ? {} : params.arguments;
    const problems = validate(tool.inputSchema, args);
    if (problems.length) {
      const why = problems.some((p) => p.startsWith('input.reason'))
        ? 'This tool changes data, so it needs a "reason" (why you are doing it, 3 to 500 characters). It goes in the audit log. '
        : '';
      return { result: toolError(`${why}Invalid input for ${tool.name}: ${problems.join('; ')}.`) };
    }
    const fn = adapter && adapter[tool.method];
    if (typeof fn !== 'function') return { result: toolError(`${tool.name} is not connected to the app yet (the adapter has no ${tool.method}).`) };
    try {
      const ctx = tool.write ? { tool: tool.name, reason: args.reason.trim(), actor, requestId: newRequestId() } : undefined;
      const input = { ...args };
      delete input.reason;
      const data = tool.write ? await fn.call(adapter, input, ctx) : await fn.call(adapter, input);
      const structured = data && typeof data === 'object' && !Array.isArray(data) ? data : { value: data ?? null };
      return { result: { content: [{ type: 'text', text: JSON.stringify(structured, null, 2) }], structuredContent: structured } };
    } catch (err) {
      const msg = err instanceof OpsError ? err.message : `Internal error in ${tool.name}: ${err && err.message ? err.message : String(err)}`;
      log(`${tool.name} failed: ${redact(msg)}`);
      return { result: toolError(redact(msg)) };
    }
  }

  async function handle(msg) {
    try {
      if (Array.isArray(msg)) return rpcError(null, -32600, 'Batches are not supported. Send one message per line.');
      if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0') return rpcError(msg && msg.id, -32600, 'Invalid request: expected a JSON-RPC 2.0 object.');
      const isRequest = 'id' in msg && msg.id !== null && (typeof msg.id === 'string' || typeof msg.id === 'number');
      if (typeof msg.method !== 'string') return isRequest ? rpcError(msg.id, -32600, 'Invalid request: no method.') : null; // a response from the client: nothing to do
      if (!isRequest) {
        if (msg.method === 'notifications/initialized') state.initialized = true;
        return null; // notifications never get a response
      }
      const { id, method, params } = msg;
      switch (method) {
        case 'initialize': {
          const asked = params && params.protocolVersion;
          state.protocolVersion = PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0];
          return ok(id, { protocolVersion: state.protocolVersion, capabilities: { tools: { listChanged: false } }, serverInfo: SERVER_INFO, instructions: INSTRUCTIONS });
        }
        case 'ping':
          return ok(id, {});
        case 'tools/list':
          return ok(id, { tools: tools.map(describeTool) });
        case 'tools/call': {
          const r = await callTool(params);
          return r.error ? rpcError(id, r.error[0], r.error[1]) : ok(id, r.result);
        }
        default:
          return rpcError(id, -32601, `Method not found: ${method}`);
      }
    } catch (err) {
      log(`internal error: ${redact(err && err.message ? err.message : String(err))}`);
      return rpcError(msg && msg.id, -32603, 'Internal error.');
    }
  }

  return { handle, state };
}

/** Run over stdio: one JSON-RPC message per line in, one per line out. */
export function serveStdio({ adapter, input = process.stdin, output = process.stdout, env = process.env } = {}) {
  const redact = redactor(secretValues(env));
  const log = (m) => process.stderr.write(`[lightsout-ops] ${redact(m)}\n`);
  const server = createServer({ adapter, log, redact, actor: env.OPS_ACTOR || 'mcp:ops' });
  const send = (m) => output.write(`${redact(JSON.stringify(m))}\n`);
  let queue = Promise.resolve();
  const rl = readline.createInterface({ input, crlfDelay: Infinity });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      send(rpcError(null, -32700, 'Parse error: each line must be one JSON-RPC message.'));
      return;
    }
    // One message at a time, in order, so writes never interleave.
    queue = queue.then(() => server.handle(msg)).then((res) => res && send(res), (err) => log(`internal error: ${err && err.message}`));
  });
  const done = new Promise((resolve) => rl.on('close', () => queue.then(resolve)));
  log(`ready: ${TOOLS.length} tools, ${adapter.name || 'custom'} adapter`);
  return { server, done };
}

function isMain() {
  try {
    return !!process.argv[1] && fs.realpathSync(path.resolve(process.argv[1])) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  process.on('uncaughtException', (err) => process.stderr.write(`[lightsout-ops] unexpected error: ${redactor(secretValues())(err && err.message)}\n`));
  process.on('unhandledRejection', (err) => process.stderr.write(`[lightsout-ops] unexpected error: ${redactor(secretValues())(err && err.message)}\n`));
  let adapter;
  try {
    adapter = loadAdapter(process.env);
  } catch (err) {
    process.stderr.write(`[lightsout-ops] ${err.message}\n`);
    process.exit(1);
  }
  serveStdio({ adapter }).done.then(() => process.exit(0));
}
