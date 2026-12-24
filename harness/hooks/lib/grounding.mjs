// Grounding before writing: the real map of a file Claude is about to change.
// What it defines, who uses it (and which of its names), what it imports, and the tests that cover it.
// Neo4j first under a strict time budget, then .lightsout/graph.json (skipped when it is too big to read
// fast; Neo4j is the fast path on big repos). Never throws.
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_CONFIG } from './common.mjs';
import { loadGraph, graphPath, reverseDeps, testsFor, langOf } from './graph.mjs';
import { neo4jFor, withBudget, markDown } from './neo4j.mjs';

export const GROUND_Q = {
  file: `MATCH (f:File {path: $p})
OPTIONAL MATCH (f)-[:DEFINES]->(s:Symbol)
RETURN f.path AS file, f.fanIn AS fanIn, collect(s.name)[0..40] AS symbols`,
  callers: `MATCH (c:File)-[:IMPORTS]->(f:File {path: $p})
OPTIONAL MATCH (c)-[:CALLS]->(s:Symbol)<-[:DEFINES]-(f)
WITH c, collect(DISTINCT s.name) AS uses
RETURN c.path AS file, uses[0..8] AS uses
ORDER BY size(uses) DESC, file
LIMIT 12`,
  deps: `MATCH (f:File {path: $p})-[:IMPORTS]->(d:File)
OPTIONAL MATCH (f)-[:CALLS]->(s:Symbol)<-[:DEFINES]-(d)
WITH d, collect(DISTINCT s.name) AS uses
RETURN d.path AS file, uses[0..8] AS uses
ORDER BY file
LIMIT 15`,
  tests: `MATCH (t:File)-[:COVERS]->(:File {path: $p})
RETURN t.path AS test
ORDER BY test
LIMIT 8`,
  siblings: `MATCH (f:File {dir: $dir})
OPTIONAL MATCH (f)-[:DEFINES]->(s:Symbol)
WITH f, collect(s.name)[0..8] AS symbols
RETURN f.path AS file, symbols
ORDER BY file
LIMIT 8`,
  symbolHome: `UNWIND $names AS n
MATCH (f:File)-[:DEFINES]->(s:Symbol {name: n})
WITH n, collect(f.path)[0..2] AS files
RETURN n AS name, files`
};

export function groundingConfig(cfg = {}) {
  return { ...DEFAULT_CONFIG.grounding, ...(cfg.grounding || {}) };
}

const dirOf = (rel) => (rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '.');

/** The map from Neo4j. Throws on any error; the caller falls back. */
export async function groundFromNeo4j(client, rel) {
  const [f, callers, deps, tests] = await Promise.all([client.run(GROUND_Q.file, { p: rel }), client.run(GROUND_Q.callers, { p: rel }), client.run(GROUND_Q.deps, { p: rel }), client.run(GROUND_Q.tests, { p: rel })]);
  const row = f.rows[0];
  const known = !!(row && row.file);
  const out = { source: 'neo4j', file: rel, known, symbols: known ? row.symbols || [] : [], fanIn: known ? Number(row.fanIn || callers.rows.length) : 0, callers: callers.rows.map((r) => ({ file: r.file, uses: r.uses || [] })), deps: deps.rows.map((r) => ({ file: r.file, uses: r.uses || [] })), tests: tests.rows.map((r) => r.test), siblings: [] };
  if (!known) out.siblings = (await client.run(GROUND_Q.siblings, { dir: dirOf(rel) })).rows.map((r) => ({ file: r.file, symbols: r.symbols || [] }));
  return out;
}

/** The same map from a loaded graph.json. */
export function groundFromGraph(graph, rel) {
  const files = graph.files || {};
  const e = files[rel];
  const out = { source: 'graph.json', file: rel, known: !!e, symbols: e ? (e.symbols || []).slice(0, 40) : [], fanIn: 0, callers: [], deps: [], tests: [], siblings: [] };
  if (e) {
    const importers = reverseDeps(graph).get(rel) || [];
    out.fanIn = importers.length;
    out.callers = importers
      .map((c) => ({ file: c, uses: ((files[c] && files[c].calls && files[c].calls[rel]) || []).slice(0, 8) }))
      .sort((a, b) => b.uses.length - a.uses.length || a.file.localeCompare(b.file))
      .slice(0, 12);
    out.deps = (e.deps || []).slice(0, 15).map((d) => ({ file: d, uses: ((e.calls && e.calls[d]) || []).slice(0, 8) }));
    out.tests = testsFor(graph, [rel]).slice(0, 8);
  } else {
    const dir = dirOf(rel);
    out.siblings = Object.keys(files)
      .filter((p) => dirOf(p) === dir)
      .sort()
      .slice(0, 8)
      .map((p) => ({ file: p, symbols: (files[p].symbols || []).slice(0, 8) }));
  }
  return out;
}

/** graph.json, unless it is too big to read within the hook's time budget. */
export function loadSmallGraph(root, maxBytes) {
  try {
    if (fs.statSync(graphPath(root)).size > maxBytes) return null;
  } catch {
    return null;
  }
  return loadGraph(root);
}

/** Neo4j under the budget, then graph.json. Returns the map or null. */
export async function ground(root, rel, cfg = {}, { client } = {}) {
  const g = groundingConfig(cfg);
  const c = client === undefined ? neo4jFor(root, cfg, { timeoutMs: g.budgetMs }) : client;
  if (c) {
    let failure = null;
    const m = await withBudget(
      g.budgetMs,
      () =>
        groundFromNeo4j(c, rel).catch((err) => {
          failure = err;
          return null;
        }),
      null
    );
    if (m) return m;
    if (failure && failure.kind !== 'query') markDown(root, failure.kind);
    else if (!failure) markDown(root, 'timeout');
  }
  const graph = loadSmallGraph(root, g.maxGraphJsonBytes);
  return graph && graph.files ? groundFromGraph(graph, rel) : null;
}

/** Where names live in the graph, for hints like "placeOrder is defined in src/order.js". Best effort. */
export async function symbolHomes(root, names, cfg = {}, { client } = {}) {
  const want = [...new Set(names)].slice(0, 20);
  if (!want.length) return {};
  const g = groundingConfig(cfg);
  const c = client === undefined ? neo4jFor(root, cfg, { timeoutMs: g.budgetMs }) : client;
  if (c) {
    const r = await withBudget(g.budgetMs, () => c.run(GROUND_Q.symbolHome, { names: want }).catch(() => null), null);
    if (r) return Object.fromEntries(r.rows.filter((x) => x.files && x.files.length).map((x) => [x.name, `defined in ${x.files.join(', ')}`]));
  }
  const graph = loadSmallGraph(root, g.maxGraphJsonBytes);
  if (!graph || !graph.files) return {};
  const out = {};
  const set = new Set(want);
  for (const [p, e] of Object.entries(graph.files))
    for (const s of e.symbols || [])
      if (set.has(s)) {
        out[s] = out[s] ? out[s] : `defined in ${p}`;
      }
  return out;
}

const list = (items, n) => (items.length > n ? `${items.slice(0, n).join(', ')}, +${items.length - n} more` : items.join(', '));

/** Short text for Claude, at most about `maxChars`. */
export function renderGrounding(m, { preFlags = [], maxChars = 2000 } = {}) {
  if (!m) return '';
  const lines = [`[lightsout grounding] ${m.file}, from the code graph (${m.source}). Edit against this map; use only names that exist.`];
  if (m.known) {
    if (m.symbols.length) lines.push(`Defines: ${list(m.symbols, 25)}`);
    if (m.callers.length) {
      lines.push(`Used by ${Math.max(m.fanIn, m.callers.length)} file(s); keep these names and signatures working, or update the callers too:`);
      for (const c of m.callers) lines.push(`- ${c.file}${c.uses.length ? ` (uses ${c.uses.join(', ')})` : ''}`);
    } else lines.push('Used by: no other file imports it (per the graph).');
    if (m.deps.length) lines.push(`Imports: ${m.deps.map((d) => `${d.file}${d.uses.length ? ` (${d.uses.join(', ')})` : ''}`).join('; ')}`);
    lines.push(m.tests.length ? `Tests that cover it, run them after the change: ${m.tests.join(', ')}` : 'No test covers it yet: add one with the change.');
  } else {
    lines.push('New file (not in the graph yet).');
    if (m.siblings.length) lines.push(`Files already in ${dirOf(m.file)}/: ${m.siblings.map((s) => `${s.file}${s.symbols.length ? ` (${s.symbols.join(', ')})` : ''}`).join('; ')}`);
  }
  if (preFlags.length) {
    lines.push('Before you write, this change refers to things that do not exist:');
    for (const f of preFlags.slice(0, 8)) lines.push(`- line ${f.line}: ${f.message}`);
  }
  let text = lines.join('\n');
  if (text.length > maxChars) text = `${text.slice(0, maxChars - 20)}\n...(cut to fit)`;
  return text;
}

/** True for files the grounding hook should look at: code the graph reads, outside the harness's own folders. */
export function groundable(root, filePath) {
  if (!filePath) return null;
  let rel = path.isAbsolute(filePath) ? path.relative(root, filePath) : filePath;
  rel = rel.split(path.sep).join('/').replace(/^\.\//, '');
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  if (rel.startsWith('.lightsout/') || rel.startsWith('.claude/') || rel.split('/').includes('node_modules')) return null;
  return langOf(rel) ? rel : null;
}
