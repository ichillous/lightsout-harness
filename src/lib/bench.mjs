// `lightsout-harness graph bench`: how fast the grounding lookup is on this repo, from Neo4j and from
// graph.json, and how long the whole hook takes end to end (a new Node process per edit, as in Claude Code).
// It measures this machine and this repo only. It does not measure how often Claude makes things up.
import path from 'node:path';
import { spawn } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { loadGraph, graphPath } from '../../harness/hooks/lib/graph.mjs';
import { groundFromGraph, groundFromNeo4j } from '../../harness/hooks/lib/grounding.mjs';
import fs from 'node:fs';
import { markUp } from '../../harness/hooks/lib/neo4j.mjs';
import { lh } from './launcher.mjs';

export function pct(values, p) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))];
}

const stats = (ms) => ({ n: ms.length, p50: round(pct(ms, 50)), p95: round(pct(ms, 95)), max: round(Math.max(...ms)) });
const round = (x) => (x === null ? null : Math.round(x * 10) / 10);

/** Evenly spread sample of the graph's files (the same picks every time for the same graph). */
export function sampleFiles(graph, n) {
  const all = Object.keys((graph && graph.files) || {}).sort();
  if (all.length <= n) return all;
  const step = all.length / n;
  return Array.from({ length: n }, (_, i) => all[Math.floor(i * step)]);
}

/**
 * Time the lookups. Options: client (a Neo4j client, or null to skip), samples, hookScript (spawn it this
 * many times: hookRuns), now (clock). Returns plain numbers in milliseconds.
 */
export async function benchGrounding(root, { client = null, samples = 30, hookScript = null, hookRuns = 5, env = {} } = {}) {
  const out = { root, files: 0, graphJsonBytes: 0, samples: 0, graphJson: null, neo4j: null, hook: null };
  let bytes = 0;
  try {
    bytes = fs.statSync(graphPath(root)).size;
  } catch {
    bytes = 0;
  }
  out.graphJsonBytes = bytes;
  const t0 = performance.now();
  const graph = loadGraph(root);
  const parseMs = performance.now() - t0;
  if (!graph || !graph.files) return { ...out, error: `No code graph yet. Run: ${lh(root)} graph` };
  out.files = Object.keys(graph.files).length;
  const picks = sampleFiles(graph, samples);
  out.samples = picks.length;

  // graph.json: every hook is a new process, so each lookup pays the parse once.
  const warm = [];
  for (const rel of picks) {
    const t = performance.now();
    groundFromGraph(graph, rel);
    warm.push(performance.now() - t);
  }
  out.graphJson = { parseMs: round(parseMs), lookup: stats(warm), perHookEstimate: round(parseMs + pct(warm, 50)) };

  if (client) {
    const ms = [];
    let errors = 0;
    for (const rel of picks) {
      const t = performance.now();
      try {
        await groundFromNeo4j(client, rel);
      } catch {
        errors++;
      }
      ms.push(performance.now() - t);
    }
    out.neo4j = { lookup: stats(ms), errors };
  }

  if (hookScript) {
    const ms = [];
    const sources = {};
    for (let i = 0; i < hookRuns; i++) {
      const input = JSON.stringify({ tool_name: 'Edit', tool_input: { file_path: picks[i % Math.max(1, picks.length)] || 'x.js', old_string: '\u0000never\u0000', new_string: '' } });
      if (client) markUp(root); // one slow first call must not turn Neo4j off for the rest of the runs
      const t = performance.now();
      const stdout = await runOnce(hookScript, input, root, env);
      ms.push(performance.now() - t);
      const src = (stdout.match(/code graph \(([^)]+)\)/) || [])[1] || 'no map';
      sources[src] = (sources[src] || 0) + 1;
    }
    out.hook = { ...stats(ms), sources };
  }
  return out;
}

// Async on purpose: a Neo4j (or test server) living in this same process must stay free to answer.
function runOnce(script, input, root, env) {
  return new Promise((resolve) => {
    let out = '';
    const child = spawn(process.execPath, [script], { cwd: root, env: { ...process.env, CLAUDE_PROJECT_DIR: root, ...env }, windowsHide: true });
    const timer = setTimeout(() => child.kill(), 15000);
    child.stdout.on('data', (d) => (out += d));
    child.on('error', () => {});
    child.on('close', () => {
      clearTimeout(timer);
      resolve(out);
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

export function renderBench(r) {
  if (r.error) return r.error;
  const lines = [
    `Grounding lookup bench: ${r.files} files in the graph, ${r.samples} sample files, graph.json ${(r.graphJsonBytes / 1e6).toFixed(1)} MB`,
    `  graph.json  parse ${r.graphJson.parseMs} ms once per hook, then lookup p50 ${r.graphJson.lookup.p50} ms, p95 ${r.graphJson.lookup.p95} ms (about ${r.graphJson.perHookEstimate} ms per edit)`,
    r.neo4j ? `  Neo4j       lookup p50 ${r.neo4j.lookup.p50} ms, p95 ${r.neo4j.lookup.p95} ms, max ${r.neo4j.lookup.max} ms${r.neo4j.errors ? `, ${r.neo4j.errors} errors` : ''}` : `  Neo4j       not up for this repo (start it with: ${lh(r.root)} graph up)`,
    r.hook ? `  whole hook  p50 ${r.hook.p50} ms, p95 ${r.hook.p95} ms over ${r.hook.n} runs (new Node process each time, as in Claude Code; map from ${Object.entries(r.hook.sources || {}).map(([k, v]) => `${k} ${v}x`).join(', ')})` : null,
    'This times lookups on this computer only. It does not measure how often Claude makes things up.'
  ];
  return lines.filter(Boolean).join('\n');
}

export const GROUND_HOOK = (pkgRoot) => path.join(pkgRoot, 'harness', 'hooks', 'ground.mjs');
