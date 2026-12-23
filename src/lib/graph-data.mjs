// The data behind the dashboard, from Neo4j when it is up and from .lightsout/graph.json otherwise.
// Both providers return the same shapes. Everything here only reads.
import fs from 'node:fs';
import path from 'node:path';
import { CONFIG_DIR, readJson } from '../../harness/hooks/lib/common.mjs';
import { loadGraph, reverseDeps, churnMap, hotSpots, moduleOf } from '../../harness/hooks/lib/graph.mjs';
import { loadLessons } from '../../harness/hooks/lib/lessons.mjs';
import { readActivity, syncStatusPath } from '../../harness/hooks/lib/graph-sync.mjs';

export const MAP_LIMIT = 300;

/** Normalize a map prefix: '' for the root, else a folder path ending in '/'. No '..', no leading '/'. */
export function cleanPrefix(p) {
  let s = String(p || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (s.split('/').some((seg) => seg === '..')) return '';
  if (s && !s.endsWith('/')) s += '/';
  return s.slice(0, 500);
}

function groupKey(rel, prefix) {
  const rest = rel.slice(prefix.length);
  const i = rest.indexOf('/');
  return i === -1 ? rest : rest.slice(0, i + 1);
}

/** Cluster nodes and edges for one level of the map. Pure, so both providers can share the shaping. */
export function shapeMap(prefix, groups, edges, limit = MAP_LIMIT) {
  const sorted = [...groups].sort((a, b) => b.files - a.files || a.key.localeCompare(b.key));
  const kept = sorted.slice(0, limit);
  const rest = sorted.slice(limit);
  const nodes = kept.map((g) => ({
    id: prefix + g.key,
    label: g.key,
    kind: g.key.endsWith('/') ? 'dir' : 'file',
    files: g.files,
    tests: g.tests,
    covered: g.covered,
    churn: g.churn,
    fanIn: g.fanIn
  }));
  if (rest.length) nodes.push({ id: `${prefix}*`, label: `${rest.length} more`, kind: 'more', files: rest.reduce((n, g) => n + g.files, 0), tests: 0, covered: 0, churn: 0, fanIn: 0 });
  const ids = new Set(nodes.map((n) => n.id));
  const outEdges = edges
    .map((e) => ({ from: prefix + e.x, to: prefix + e.y, weight: e.w }))
    .filter((e) => ids.has(e.from) && ids.has(e.to) && e.from !== e.to)
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 2000);
  return { prefix, nodes, edges: outEdges, truncated: rest.length };
}

function latestRun(root) {
  const dir = path.join(root, CONFIG_DIR, 'runs');
  let ids = [];
  try {
    ids = fs.readdirSync(dir).sort();
  } catch {
    return null;
  }
  for (const id of ids.reverse()) {
    const p = readJson(path.join(dir, id, 'progress.json'), null) || readJson(path.join(dir, id, 'summary.json'), null);
    if (p) return { id, ...p };
  }
  return null;
}

/** What doesn't depend on the graph backend: the run, lessons, activity, last sync. */
export function diskData(root) {
  const run = latestRun(root);
  return {
    run,
    lessons: loadLessons(root).filter((l) => l.status !== 'rejected').slice(-30).reverse().map((l) => ({ id: l.id, date: l.date, tags: l.tags, rule: l.rule, broke: l.broke, status: l.status, hits: l.hits })),
    activity: readActivity(root, 40),
    sync: readJson(syncStatusPath(root), null)
  };
}

export function localProvider(root, cfg = {}) {
  const depth = (cfg.graph && cfg.graph.moduleDepth) || 2;
  const graph = () => {
    const g = loadGraph(root);
    return g && g.files ? g : { files: {}, history: [] };
  };
  const coveredSet = (g) => {
    const s = new Set();
    for (const info of Object.values(g.files)) if (info.test) for (const c of info.covers || []) s.add(c);
    return s;
  };
  return {
    name: 'graph.json',
    async summary() {
      const g = graph();
      const files = Object.values(g.files);
      return {
        backend: 'graph.json',
        files: files.length,
        symbols: files.reduce((n, f) => n + (f.symbols || []).length, 0),
        tests: files.filter((f) => f.test).length,
        modules: new Set(Object.keys(g.files).map((f) => moduleOf(f, depth))).size,
        imports: files.reduce((n, f) => n + (f.deps || []).length, 0),
        head: g.head || null,
        partial: !!g.partial,
        builtAt: g.builtAt || null
      };
    },
    async map(prefixIn) {
      const prefix = cleanPrefix(prefixIn);
      const g = graph();
      const churn = churnMap(g);
      const rev = reverseDeps(g);
      const covered = coveredSet(g);
      const groups = new Map();
      for (const [rel, info] of Object.entries(g.files)) {
        if (!rel.startsWith(prefix)) continue;
        const key = groupKey(rel, prefix);
        const cur = groups.get(key) || { key, files: 0, tests: 0, covered: 0, churn: 0, fanIn: 0 };
        cur.files++;
        if (info.test) cur.tests++;
        else if (covered.has(rel)) cur.covered++;
        cur.churn += churn.get(rel) || 0;
        cur.fanIn += (rev.get(rel) || []).length;
        groups.set(key, cur);
      }
      const edges = new Map();
      for (const [rel, info] of Object.entries(g.files)) {
        if (!rel.startsWith(prefix)) continue;
        const x = groupKey(rel, prefix);
        for (const d of info.deps || []) {
          if (!d.startsWith(prefix)) continue;
          const y = groupKey(d, prefix);
          if (x === y) continue;
          const k = `${x}\n${y}`;
          edges.set(k, (edges.get(k) || 0) + 1);
        }
      }
      return shapeMap(prefix, [...groups.values()], [...edges].map(([k, w]) => ({ x: k.split('\n')[0], y: k.split('\n')[1], w })));
    },
    async hotspots() {
      const h = hotSpots(graph(), 12);
      return { byChurn: h.byChurn, byFanIn: h.byFanIn };
    },
    async coverage() {
      const g = graph();
      const covered = coveredSet(g);
      const churn = churnMap(g);
      const rev = reverseDeps(g);
      const mods = new Map();
      const uncovered = [];
      for (const [rel, info] of Object.entries(g.files)) {
        if (info.test) continue;
        const m = moduleOf(rel, depth);
        const cur = mods.get(m) || { module: m, files: 0, covered: 0 };
        cur.files++;
        if (covered.has(rel)) cur.covered++;
        else uncovered.push({ file: rel, churn: churn.get(rel) || 0, fanIn: (rev.get(rel) || []).length });
        mods.set(m, cur);
      }
      uncovered.sort((a, b) => b.churn + b.fanIn - (a.churn + a.fanIn) || a.file.localeCompare(b.file));
      const modules = [...mods.values()].sort((a, b) => b.files - a.files || a.module.localeCompare(b.module)).slice(0, 200);
      const total = modules.reduce((n, m) => n + m.files, 0);
      const cov = modules.reduce((n, m) => n + m.covered, 0);
      return { modules, total, covered: cov, uncoveredHot: uncovered.slice(0, 10) };
    },
    async commits() {
      return (graph().history || []).slice(0, 15).map((c) => ({ short: c.short, date: c.date, subject: c.subject, files: (c.files || []).length }));
    }
  };
}

const NQ = {
  summary: `OPTIONAL MATCH (f:File) WITH count(f) AS files, sum(CASE WHEN f.test THEN 1 ELSE 0 END) AS tests
OPTIONAL MATCH (s:Symbol) WITH files, tests, count(s) AS symbols
OPTIONAL MATCH (m:Module) WITH files, tests, symbols, count(m) AS modules
OPTIONAL MATCH (:File)-[i:IMPORTS]->(:File) WITH files, tests, symbols, modules, count(i) AS imports
OPTIONAL MATCH (meta:LightsoutMeta {key: 'sync'})
RETURN files, tests, symbols, modules, imports, meta.head AS head, meta.partial AS partial, meta.at AS builtAt`,
  groups: `MATCH (f:File) WHERE f.path STARTS WITH $prefix
WITH f, split(substring(f.path, size($prefix)), '/') AS parts
WITH f, CASE WHEN size(parts) > 1 THEN parts[0] + '/' ELSE parts[0] END AS key
OPTIONAL MATCH (t:File)-[:COVERS]->(f)
WITH key, f, count(t) > 0 AS isCovered
RETURN key, count(f) AS files, sum(CASE WHEN f.test THEN 1 ELSE 0 END) AS tests,
       sum(CASE WHEN NOT f.test AND isCovered THEN 1 ELSE 0 END) AS covered,
       sum(coalesce(f.churn, 0)) AS churn, sum(coalesce(f.fanIn, 0)) AS fanIn
ORDER BY files DESC
LIMIT 2000`,
  edges: `MATCH (a:File)-[:IMPORTS]->(b:File)
WHERE a.path STARTS WITH $prefix AND b.path STARTS WITH $prefix
WITH split(substring(a.path, size($prefix)), '/') AS pa, split(substring(b.path, size($prefix)), '/') AS pb
WITH CASE WHEN size(pa) > 1 THEN pa[0] + '/' ELSE pa[0] END AS x, CASE WHEN size(pb) > 1 THEN pb[0] + '/' ELSE pb[0] END AS y
WHERE x <> y
RETURN x, y, count(*) AS w
ORDER BY w DESC
LIMIT 4000`,
  byChurn: `MATCH (f:File) WHERE f.churn > 0
RETURN f.path AS file, f.churn AS churn, coalesce(f.fanIn, 0) AS fanIn
ORDER BY churn DESC, fanIn DESC, file LIMIT 12`,
  byFanIn: `MATCH (f:File) WHERE f.fanIn > 0
RETURN f.path AS file, coalesce(f.churn, 0) AS churn, f.fanIn AS fanIn
ORDER BY fanIn DESC, churn DESC, file LIMIT 12`,
  coverage: `MATCH (f:File) WHERE NOT f.test
OPTIONAL MATCH (t:File)-[:COVERS]->(f)
WITH f.module AS module, f, count(t) > 0 AS isCovered
RETURN module, count(f) AS files, sum(CASE WHEN isCovered THEN 1 ELSE 0 END) AS covered
ORDER BY files DESC, module LIMIT 200`,
  uncovered: `MATCH (f:File) WHERE NOT f.test AND NOT ()-[:COVERS]->(f)
RETURN f.path AS file, coalesce(f.churn, 0) AS churn, coalesce(f.fanIn, 0) AS fanIn
ORDER BY churn + fanIn DESC, file LIMIT 10`,
  commits: `MATCH (c:Commit) OPTIONAL MATCH (c)-[:TOUCHES]->(f:File)
WITH c, count(f) AS files
RETURN c.short AS short, c.date AS date, c.subject AS subject, files
ORDER BY date DESC LIMIT 15`
};

const num = (v) => (typeof v === 'number' ? v : Number(v || 0));

export function neo4jProvider(client) {
  return {
    name: 'neo4j',
    async summary() {
      const r = (await client.run(NQ.summary)).rows[0] || {};
      return { backend: 'neo4j', files: num(r.files), symbols: num(r.symbols), tests: num(r.tests), modules: num(r.modules), imports: num(r.imports), head: r.head || null, partial: !!r.partial, builtAt: r.builtAt || null };
    },
    async map(prefixIn) {
      const prefix = cleanPrefix(prefixIn);
      const [g, e] = await Promise.all([client.run(NQ.groups, { prefix }), client.run(NQ.edges, { prefix })]);
      const groups = g.rows.map((r) => ({ key: r.key, files: num(r.files), tests: num(r.tests), covered: num(r.covered), churn: num(r.churn), fanIn: num(r.fanIn) }));
      return shapeMap(prefix, groups, e.rows.map((r) => ({ x: r.x, y: r.y, w: num(r.w) })));
    },
    async hotspots() {
      const [a, b] = await Promise.all([client.run(NQ.byChurn), client.run(NQ.byFanIn)]);
      const shape = (r) => ({ file: r.file, churn: num(r.churn), fanIn: num(r.fanIn) });
      return { byChurn: a.rows.map(shape), byFanIn: b.rows.map(shape) };
    },
    async coverage() {
      const [m, u] = await Promise.all([client.run(NQ.coverage), client.run(NQ.uncovered)]);
      const modules = m.rows.map((r) => ({ module: r.module, files: num(r.files), covered: num(r.covered) }));
      return { modules, total: modules.reduce((n, x) => n + x.files, 0), covered: modules.reduce((n, x) => n + x.covered, 0), uncoveredHot: u.rows.map((r) => ({ file: r.file, churn: num(r.churn), fanIn: num(r.fanIn) })) };
    },
    async commits() {
      return (await client.run(NQ.commits)).rows.map((r) => ({ short: r.short, date: r.date, subject: r.subject, files: num(r.files) }));
    }
  };
}
