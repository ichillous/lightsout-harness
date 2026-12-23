// Mirrors the code graph into Neo4j, in batches, incrementally.
// Model:
//   (:File {path, lang, hash, test, module, dir, name, symbolCount, churn, fanIn})
//   (:Symbol {id: "<path>#<name>", name, lname, file})   (:Module {path})
//   (:Commit {sha, short, date, subject})                 (:Lesson {id, date, tags, rule, broke, fix, status})
//   (File)-[:DEFINES]->(Symbol)  (File)-[:IMPORTS]->(File)  (File)-[:CALLS]->(Symbol)
//   (File {test:true})-[:COVERS]->(File)  (File)-[:IN_MODULE]->(Module)  (Module)-[:DEPENDS_ON {weight}]->(Module)
//   (Commit)-[:TOUCHES]->(File)
// Only files whose signature (content hash + resolved imports + calls + covers) changed are sent.
// Each batch is one UNWIND/MERGE per kind; state is saved after every batch, so a sync that hits its
// time cap resumes where it stopped.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { CONFIG_DIR, readJson, writeJson, DEFAULT_CONFIG } from './common.mjs';
import { updateGraph, graphPath, loadGraph, churnMap, moduleOf, GRAPH_VERSION } from './graph.mjs';
import { loadLessons } from './lessons.mjs';
import { neo4jFor, markDown, markUp } from './neo4j.mjs';

export const SCHEMA_VERSION = 1;

export const SCHEMA = [
  'CREATE CONSTRAINT lightsout_file IF NOT EXISTS FOR (n:File) REQUIRE n.path IS UNIQUE',
  'CREATE CONSTRAINT lightsout_symbol IF NOT EXISTS FOR (n:Symbol) REQUIRE n.id IS UNIQUE',
  'CREATE CONSTRAINT lightsout_module IF NOT EXISTS FOR (n:Module) REQUIRE n.path IS UNIQUE',
  'CREATE CONSTRAINT lightsout_commit IF NOT EXISTS FOR (n:Commit) REQUIRE n.sha IS UNIQUE',
  'CREATE CONSTRAINT lightsout_lesson IF NOT EXISTS FOR (n:Lesson) REQUIRE n.id IS UNIQUE',
  'CREATE CONSTRAINT lightsout_meta IF NOT EXISTS FOR (n:LightsoutMeta) REQUIRE n.key IS UNIQUE',
  'CREATE INDEX lightsout_symbol_lname IF NOT EXISTS FOR (n:Symbol) ON (n.lname)',
  'CREATE INDEX lightsout_file_module IF NOT EXISTS FOR (n:File) ON (n.module)',
  'CREATE INDEX lightsout_file_test IF NOT EXISTS FOR (n:File) ON (n.test)',
  'CREATE INDEX lightsout_file_churn IF NOT EXISTS FOR (n:File) ON (n.churn)'
];

const Q = {
  files: `UNWIND $rows AS r
MERGE (f:File {path: r.path})
SET f.lang = r.lang, f.hash = r.hash, f.test = r.test, f.module = r.module, f.dir = r.dir, f.name = r.name,
    f.symbolCount = r.symbolCount, f.churn = r.churn, f.updatedAt = $now
MERGE (m:Module {path: r.module})
MERGE (f)-[:IN_MODULE]->(m)
WITH f
OPTIONAL MATCH (f)-[e:IMPORTS|CALLS|COVERS]->()
DELETE e`,
  dropSymbols: `UNWIND $rows AS r
MATCH (f:File {path: r.path})-[:DEFINES]->(s:Symbol)
WHERE NOT s.name IN r.symbols
DETACH DELETE s`,
  symbols: `UNWIND $rows AS r
MATCH (f:File {path: r.path})
MERGE (s:Symbol {id: r.id})
SET s.name = r.name, s.lname = toLower(r.name), s.file = r.path
MERGE (f)-[:DEFINES]->(s)`,
  imports: `UNWIND $rows AS r
MATCH (a:File {path: r.from})
MERGE (b:File {path: r.to})
MERGE (a)-[:IMPORTS]->(b)`,
  calls: `UNWIND $rows AS r
MATCH (a:File {path: r.from})
MERGE (s:Symbol {id: r.id})
ON CREATE SET s.name = r.name, s.lname = toLower(r.name), s.file = r.to
MERGE (a)-[:CALLS]->(s)`,
  covers: `UNWIND $rows AS r
MATCH (t:File {path: r.test})
MERGE (f:File {path: r.file})
MERGE (t)-[:COVERS]->(f)`,
  remove: `UNWIND $paths AS p
MATCH (f:File {path: p})
OPTIONAL MATCH (f)-[:DEFINES]->(s:Symbol)
DETACH DELETE s, f`,
  churn: `UNWIND $rows AS r
MATCH (f:File {path: r.path})
SET f.churn = r.churn`,
  fanIn: `MATCH (f:File)
OPTIONAL MATCH (f)<-[i:IMPORTS]-()
WITH f, count(i) AS n
SET f.fanIn = n`,
  modules: `MATCH (:Module)-[d:DEPENDS_ON]->() DELETE d
WITH count(*) AS gone
MATCH (a:File)-[:IMPORTS]->(b:File)
WHERE a.module IS NOT NULL AND b.module IS NOT NULL AND a.module <> b.module
WITH a.module AS x, b.module AS y, count(*) AS w
MATCH (m1:Module {path: x}), (m2:Module {path: y})
MERGE (m1)-[d:DEPENDS_ON]->(m2)
SET d.weight = w`,
  fanInFor: `UNWIND $paths AS p
MATCH (f:File {path: p})
OPTIONAL MATCH (f)<-[i:IMPORTS]-()
WITH f, count(i) AS n
SET f.fanIn = n`,
  modulesFor: `UNWIND $mods AS mp
OPTIONAL MATCH (:Module {path: mp})-[d:DEPENDS_ON]->()
DELETE d
WITH count(*) AS gone
MATCH (a:File)-[:IMPORTS]->(b:File)
WHERE a.module IN $mods AND b.module IS NOT NULL AND a.module <> b.module
WITH a.module AS x, b.module AS y, count(*) AS w
MATCH (m1:Module {path: x}), (m2:Module {path: y})
MERGE (m1)-[d:DEPENDS_ON]->(m2)
SET d.weight = w`,
  emptyModules: `MATCH (m:Module) WHERE NOT (m)<-[:IN_MODULE]-() DETACH DELETE m`,
  commits: `UNWIND $rows AS r
MERGE (c:Commit {sha: r.sha})
SET c.short = r.short, c.date = r.date, c.subject = r.subject
WITH c, r
UNWIND r.files AS p
MATCH (f:File {path: p})
MERGE (c)-[:TOUCHES]->(f)`,
  oldCommits: `MATCH (c:Commit) WHERE NOT c.sha IN $keep DETACH DELETE c`,
  lessons: `MATCH (l:Lesson) DETACH DELETE l
WITH count(*) AS gone
UNWIND $rows AS r
MERGE (l:Lesson {id: r.id})
SET l.date = r.date, l.tags = r.tags, l.rule = r.rule, l.broke = r.broke, l.fix = r.fix, l.status = r.status, l.hits = r.hits`,
  meta: `MERGE (m:LightsoutMeta {key: 'sync'})
SET m.at = $now, m.head = $head, m.files = $files, m.partial = $partial, m.graphVersion = $graphVersion`,
  wipe: `MATCH (n) WHERE n:File OR n:Symbol OR n:Module OR n:Commit OR n:Lesson OR n:LightsoutMeta
WITH n LIMIT 5000
DETACH DELETE n
RETURN count(*) AS deleted`
};

export function syncStatePath(root) {
  return path.join(root, CONFIG_DIR, 'state', 'neo4j-sync.json');
}

export function syncStatusPath(root) {
  return path.join(root, CONFIG_DIR, 'state', 'graph-sync.json');
}

export function activityPath(root) {
  return path.join(root, CONFIG_DIR, 'state', 'activity.jsonl');
}

/** A short fingerprint of what Neo4j holds for one file. */
export function fileSignature(entry) {
  const h = crypto.createHash('sha1');
  h.update(JSON.stringify([entry.hash, entry.test, entry.symbols, entry.deps || [], entry.calls || {}, entry.covers || []]));
  return h.digest('hex').slice(0, 16);
}

/** Pure: which files to send and which to remove, given the graph and what Neo4j already holds. */
export function planSync(graph, state) {
  const have = (state && state.files) || {};
  const upsert = [];
  const sigs = {};
  for (const [rel, entry] of Object.entries(graph.files || {})) {
    const sig = fileSignature(entry);
    sigs[rel] = sig;
    if (have[rel] !== sig) upsert.push(rel);
  }
  const remove = Object.keys(have).filter((rel) => !graph.files[rel]);
  return { upsert, remove, sigs };
}

function chunks(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

function lessonsHash(lessons) {
  return crypto.createHash('sha1').update(JSON.stringify(lessons)).digest('hex').slice(0, 16);
}

/** Append one line to the activity log the dashboard shows (kept to the last 500 lines). */
export function logActivity(root, entry) {
  try {
    const file = activityPath(root);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n');
    const st = fs.statSync(file);
    if (st.size > 400_000) {
      const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).slice(-500);
      fs.writeFileSync(file, lines.join('\n') + '\n');
    }
  } catch {
    // never block on the activity log
  }
}

export function readActivity(root, n = 50) {
  try {
    return fs
      .readFileSync(activityPath(root), 'utf8')
      .split('\n')
      .filter(Boolean)
      .slice(-n)
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .reverse();
  } catch {
    return [];
  }
}

/**
 * Send the graph to Neo4j. Options: client (required), full (wipe and resend everything),
 * budgetMs (time cap; the rest is sent next time), batchSize (files per request).
 * Returns { ok, partial, upserted, removed, batches, ms }.
 */
export async function syncToNeo4j(root, cfg, { client, graph, full = false, budgetMs, batchSize, now = () => new Date().toISOString() } = {}) {
  const n = { ...DEFAULT_CONFIG.graph.neo4j, ...((cfg.graph && cfg.graph.neo4j) || {}) };
  const size = Math.max(1, Math.min(5000, batchSize || n.batchSize || 500));
  const budget = budgetMs ?? n.syncBudgetMs ?? 60000;
  const started = Date.now();
  const over = () => Date.now() - started > budget;
  const g = graph || loadGraph(root);
  if (!g || !g.files) return { ok: false, partial: true, upserted: 0, removed: 0, batches: 0, ms: 0, error: 'no graph yet' };
  const depth = (cfg.graph && cfg.graph.moduleDepth) || 2;

  let state = full ? null : readJson(syncStatePath(root), null);
  if (state && state.graphVersion !== GRAPH_VERSION) state = null;
  const t = { timeoutMs: Math.max(5000, Math.min(60000, budget)) };

  if (full || !state) {
    // Start clean: only lightsout's own labels are touched.
    for (let i = 0; i < 10000; i++) {
      const r = await client.run(Q.wipe, {}, t);
      if (!r.rows[0] || !r.rows[0].deleted) break;
      if (over()) return { ok: true, partial: true, upserted: 0, removed: 0, batches: 0, ms: Date.now() - started };
    }
    state = { graphVersion: GRAPH_VERSION, schema: 0, files: {}, commitsHead: null, lessons: null, churn: {} };
  }
  if (state.schema !== SCHEMA_VERSION) {
    for (const s of SCHEMA) await client.run(s, {}, t);
    state.schema = SCHEMA_VERSION;
  }
  const save = () => writeJson(syncStatePath(root), state);
  save();

  const { upsert, remove, sigs } = planSync(g, state);
  const churn = churnMap(g);
  let batches = 0;
  let upserted = 0;
  let removed = 0;
  let partial = false;

  for (const part of chunks(remove, size)) {
    if (over()) {
      partial = true;
      break;
    }
    await client.run(Q.remove, { paths: part }, t);
    for (const p of part) delete state.files[p];
    removed += part.length;
    batches++;
    save();
  }

  for (const part of partial ? [] : chunks(upsert, size)) {
    if (over()) {
      partial = true;
      break;
    }
    const at = now();
    const fileRows = part.map((rel) => {
      const e = g.files[rel];
      return { path: rel, lang: e.lang, hash: e.hash || null, test: !!e.test, module: moduleOf(rel, depth), dir: rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '.', name: rel.split('/').pop(), symbolCount: (e.symbols || []).length, churn: churn.get(rel) || 0 };
    });
    await client.run(Q.files, { rows: fileRows, now: at }, t);
    await client.run(Q.dropSymbols, { rows: part.map((rel) => ({ path: rel, symbols: g.files[rel].symbols || [] })) }, t);
    const symRows = part.flatMap((rel) => (g.files[rel].symbols || []).map((name) => ({ path: rel, name, id: `${rel}#${name}` })));
    for (const s of chunks(symRows, size * 10)) await client.run(Q.symbols, { rows: s }, t);
    const impRows = part.flatMap((rel) => (g.files[rel].deps || []).map((to) => ({ from: rel, to })));
    for (const s of chunks(impRows, size * 10)) await client.run(Q.imports, { rows: s }, t);
    const callRows = part.flatMap((rel) => Object.entries(g.files[rel].calls || {}).flatMap(([to, names]) => names.map((name) => ({ from: rel, to, name, id: `${to}#${name}` }))));
    for (const s of chunks(callRows, size * 10)) await client.run(Q.calls, { rows: s }, t);
    const covRows = part.flatMap((rel) => (g.files[rel].covers || []).map((file) => ({ test: rel, file })));
    for (const s of chunks(covRows, size * 10)) await client.run(Q.covers, { rows: s }, t);
    for (const rel of part) state.files[rel] = sigs[rel];
    upserted += part.length;
    batches++;
    save();
  }

  if (!partial && !over()) {
    // Churn for files whose commit count changed without their content changing.
    const churnRows = [];
    const prevChurn = state.churn || {};
    for (const rel of Object.keys(g.files)) {
      const c = churn.get(rel) || 0;
      if ((prevChurn[rel] || 0) !== c) churnRows.push({ path: rel, churn: c });
    }
    for (const s of chunks(churnRows, size * 10)) await client.run(Q.churn, { rows: s }, t);
    state.churn = Object.fromEntries([...churn]);

    if (state.commitsHead !== g.head && Array.isArray(g.history)) {
      for (const s of chunks(g.history, Math.max(1, Math.floor(size / 5)))) await client.run(Q.commits, { rows: s }, t);
      await client.run(Q.oldCommits, { keep: g.history.map((c) => c.sha) }, t);
      state.commitsHead = g.head;
    }
    const lessons = loadLessons(root).map((l) => ({ id: l.id, date: l.date, tags: l.tags, rule: l.rule, broke: l.broke, fix: l.fix, status: l.status, hits: l.hits || 0 }));
    const lh = lessonsHash(lessons);
    if (state.lessons !== lh) {
      await client.run(Q.lessons, { rows: lessons }, t);
      state.lessons = lh;
    }
    if (upserted || removed) {
      // Small changes (the edit hook): recount only what they touch. Big ones: recount everything.
      const touched = [...upsert, ...remove];
      if (touched.length <= 2000) {
        const paths = new Set(touched);
        for (const rel of touched) for (const d of (g.files[rel] && g.files[rel].deps) || []) paths.add(d);
        for (const part of chunks([...paths], size * 10)) await client.run(Q.fanInFor, { paths: part }, t);
        const mods = [...new Set(touched.map((rel) => moduleOf(rel, depth)))];
        await client.run(Q.modulesFor, { mods }, t);
      } else {
        await client.run(Q.fanIn, {}, t);
        await client.run(Q.modules, {}, t);
      }
      await client.run(Q.emptyModules, {}, t);
    }
    await client.run(Q.meta, { now: now(), head: g.head, files: Object.keys(g.files).length, partial: !!g.partial, graphVersion: GRAPH_VERSION }, t);
    save();
  } else partial = true;

  return { ok: true, partial, upserted, removed, batches, ms: Date.now() - started };
}

/**
 * The one call every trigger uses (edit hook, round end, `graph sync`): bring graph.json up to date,
 * then mirror it into Neo4j when Neo4j is set up. Never throws. Writes a status file that the
 * dashboard watches, so it refreshes on every sync.
 */
export async function syncAll(root, cfg, { only = null, full = false, budgetMs, client, log = () => {}, reason = 'sync' } = {}) {
  const started = Date.now();
  const status = { at: null, reason, backend: 'graph.json', ok: true, partial: false, files: 0, changed: 0, removed: 0, upserted: 0, ms: 0 };
  let graph = null;
  try {
    const gBudget = Math.max(1000, Math.min(budgetMs ?? 30000, 120000));
    const r = updateGraph(root, cfg, { budgetMs: gBudget, full, only });
    graph = r.graph;
    writeJson(graphPath(root), graph);
    status.files = Object.keys(graph.files).length;
    status.changed = r.changed.length;
    status.removed = r.removed.length;
    status.partial = r.partial;
  } catch (err) {
    status.ok = false;
    status.error = `graph: ${String(err && err.message).slice(0, 200)}`;
  }
  const c = client === undefined ? neo4jFor(root, cfg, { ignoreDown: true, timeoutMs: 15000 }) : client;
  if (graph && c) {
    try {
      const s = await syncToNeo4j(root, cfg, { client: c, graph, full, budgetMs });
      status.backend = 'neo4j';
      status.upserted = s.upserted;
      status.removed = Math.max(status.removed, s.removed);
      status.partial = status.partial || s.partial;
      markUp(root);
    } catch (err) {
      status.neo4jError = String(err && err.message).slice(0, 200);
      markDown(root, err && err.kind);
      log(`Neo4j sync skipped: ${status.neo4jError}. The harness keeps working on graph.json.`);
    }
  }
  status.ms = Date.now() - started;
  status.at = new Date().toISOString();
  try {
    writeJson(syncStatusPath(root), status);
  } catch {
    // ignore
  }
  if (status.changed || status.removed || status.upserted || full) logActivity(root, { kind: 'sync', reason, backend: status.backend, changed: status.changed, removed: status.removed, partial: status.partial });
  return status;
}

