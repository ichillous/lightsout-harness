// A small MCP client over stdio: one JSON-RPC message per line, like Claude Code talks to the server.
import { spawn } from 'node:child_process';
import { stopChild } from './processes.mjs';

/** Start an MCP server (`node <server>`) and do the handshake. Resolves { call, rpc, close, child, tools }. */
export async function connectMcp({ server, cwd, env = {}, timeoutMs = 20000 }) {
  const child = spawn(process.execPath, [server], { cwd, env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  child.stdin.on('error', () => {});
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
        continue;
      }
      const w = waiting.get(msg.id);
      if (w) {
        waiting.delete(msg.id);
        w.resolve(msg);
      }
    }
  });
  const failAll = (why) => {
    for (const w of waiting.values()) w.reject(new Error(`${why} ${stderr.trim()}`.trim()));
    waiting.clear();
  };
  child.on('exit', (code) => failAll(`The MCP server stopped (exit ${code}).`));
  child.on('error', (e) => failAll(`Could not start the MCP server: ${e.message}.`));

  let nextId = 1;
  const rpc = (method, params) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        waiting.delete(id);
        reject(new Error(`The MCP server did not answer ${method} within ${timeoutMs / 1000} s.`));
      }, timeoutMs);
      waiting.set(id, { resolve: (m) => (clearTimeout(timer), resolve(m)), reject: (e) => (clearTimeout(timer), reject(e)) });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });

  const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'lightsout-demo', version: '1' } });
  if (init.error) throw new Error(`MCP handshake failed: ${init.error.message}`);
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  const list = await rpc('tools/list', {});
  const tools = ((list.result && list.result.tools) || []).map((t) => t.name);

  /** Call a tool. Resolves { ok, data, text }: ok is false for a tool error (Claude would read it and retry). */
  async function call(name, args = {}) {
    const r = await rpc('tools/call', { name, arguments: args });
    if (r.error) throw new Error(`${name}: ${r.error.message}`);
    const text = (r.result.content || []).map((c) => c.text).join('\n');
    return { ok: !r.result.isError, data: r.result.structuredContent || null, text };
  }
  return { call, rpc, tools, child, protocol: init.result.protocolVersion, close: () => stopChild(child) };
}
