// Builds the 4D context block: files (D1), symbols (D2), edges (D3) and time (D4),
// capped at a token budget (default about 1,500 tokens).
// Two sources give the same answers: Neo4j when it is up (fast on huge repos, full graph), and
// .lightsout/graph.json otherwise. Neo4j gets a strict time budget; on any error or timeout the
// block is built from graph.json instead, silently.
import { estimateTokens, DEFAULT_CONFIG } from './common.mjs';
import { ensureGraph, importersOf, blastRadius, testsFor, hotSpots } from './graph.mjs';
import { recentCommits, isRepo } from './git.mjs';
import { loadLessons, relevantLessons } from './lessons.mjs';
import { redact } from './redact.mjs';
import { neo4jFor, withBudget, markDown } from './neo4j.mjs';

const STOP = new Set(
  'the and for with that this from into have will your what when where which make add fix use using need needs should would could please also then than them they there their about after before build create update change file files code test tests just like into onto over under more most some only every each other new old get set run all any can not but are was were has had its it our out'.split(' ')
);

export function promptWords(prompt) {
  const words = new Set();
  const raw = String(prompt).match(/[A-Za-z_][A-Za-z0-9_]*(?:[./-][A-Za-z0-9_]+)*/g) || [];
  for (const token of raw) {
    const lower = token.toLowerCase();
    if (lower.length >= 3 && !STOP.has(lower)) words.add(lower);
    for (const part of token.split(/[./_-]|(?<=[a-z0-9])(?=[A-Z])/)) {
      const p = part.toLowerCase();
      if (p.length >= 3 && !STOP.has(p)) words.add(p);
    }
  }
  return words;
}

export function rankFiles(graph, words, limit) {
  const scored = [];
  for (const [file, info] of Object.entries(graph.files)) {
    const lowerPath = file.toLowerCase();
    let score = 0;
    const hits = [];
    for (const s of info.symbols) {
      const ls = s.toLowerCase();
      if (words.has(ls)) {
        score += 5;
        hits.push(s);
      } else if (ls.length > 4 && [...words].some((w) => w.length > 3 && ls.includes(w))) {
        score += 1;
        if (hits.length < 6) hits.push(s);
      }
    }
    for (const w of words) if (lowerPath.includes(w)) score += 2;
    if (score > 0) scored.push({ file, score, hits: [...new Set(hits)].slice(0, 6) });
  }
  scored.sort((a, b) => b.score - a.score || a.file.localeCompare(b.file));
  return scored.slice(0, limit);
}

/** The graph part of the context from graph.json: top files, callers, blast radius, tests, hot spots. */
export function localSlice(graph, words, cfg) {
  const top = rankFiles(graph, words, cfg.context.files);
  const files = top.map((t) => t.file);
  const callers = top.slice(0, 3).map((t) => ({ file: t.file, callers: importersOf(graph, t.file).slice(0, 4) }));
  const blast = files.length ? blastRadius(graph, files.slice(0, 3), { depth: 3, limit: 12 }).filter((b) => b.hops > 1) : [];
  const tests = files.length ? testsFor(graph, files).slice(0, 6) : [];
  const hot = new Set(hotSpots(graph, 20).byChurn.filter((h) => h.churn >= 2).map((h) => h.file));
  return { source: 'graph.json', top, callers, blast, tests, hot: files.filter((f) => hot.has(f)) };
}

const NEO = {
  bySymbol: `UNWIND $words AS w
MATCH (s:Symbol {lname: w})<-[:DEFINES]-(f:File)
RETURN f.path AS file, collect(DISTINCT s.name)[0..6] AS hits, count(DISTINCT s) AS n
ORDER BY n DESC, file
LIMIT 50`,
  byPath: `MATCH (f:File)
WHERE any(w IN $words WHERE toLower(f.path) CONTAINS w)
RETURN f.path AS file, size([w IN $words WHERE toLower(f.path) CONTAINS w]) AS n
LIMIT 200`,
  callers: `UNWIND $files AS p
MATCH (a:File)-[:IMPORTS]->(:File {path: p})
WITH p, a.path AS caller ORDER BY caller
RETURN p AS file, collect(caller)[0..$limit] AS callers`,
  tests: `UNWIND $files AS p
MATCH (t:File)-[:COVERS]->(:File {path: p})
RETURN DISTINCT t.path AS test
ORDER BY test
LIMIT 8`,
  hot: `UNWIND $files AS p
MATCH (f:File {path: p})
WHERE f.churn >= $min
RETURN f.path AS file`,
  churnFloor: `MATCH (f:File) WHERE f.churn > 0
RETURN f.churn AS c ORDER BY c DESC SKIP 19 LIMIT 1`
};

/** The same slice from Neo4j. Throws on any Neo4j error; the caller falls back. */
export async function neo4jSlice(client, words, cfg) {
  const w = [...words];
  const [sym, byPath] = await Promise.all([client.run(NEO.bySymbol, { words: w }), client.run(NEO.byPath, { words: w })]);
  const score = new Map();
  for (const r of sym.rows) score.set(r.file, { file: r.file, score: 5 * Number(r.n || 0), hits: r.hits || [] });
  for (const r of byPath.rows) {
    const cur = score.get(r.file) || { file: r.file, score: 0, hits: [] };
    cur.score += 2 * Number(r.n || 0);
    score.set(r.file, cur);
  }
  const top = [...score.values()].sort((a, b) => b.score - a.score || a.file.localeCompare(b.file)).slice(0, cfg.context.files);
  const files = top.map((t) => t.file);
  if (!files.length) return { source: 'neo4j', top, callers: [], blast: [], tests: [], hot: [] };
  const first = files.slice(0, 3);
  const [callersR, testsR, floorR] = await Promise.all([client.run(NEO.callers, { files: first, limit: 4 }), client.run(NEO.tests, { files }), client.run(NEO.churnFloor, {})]);
  const callers = first.map((f) => ({ file: f, callers: (callersR.rows.find((r) => r.file === f) || {}).callers || [] }));
  // Blast radius: importers of importers, breadth first, capped.
  const seen = new Map();
  let frontier = first;
  for (let hop = 1; hop <= 3 && frontier.length && seen.size < 12; hop++) {
    const r = await client.run(NEO.callers, { files: frontier.slice(0, 50), limit: 50 });
    const next = [];
    for (const row of r.rows)
      for (const c of row.callers || []) {
        if (seen.has(c) || files.includes(c)) continue;
        seen.set(c, hop);
        next.push(c);
      }
    frontier = next;
  }
  const blast = [...seen].map(([file, hops]) => ({ file, hops })).filter((b) => b.hops > 1).slice(0, 12);
  const floor = floorR.rows[0] ? Number(floorR.rows[0].c) : 1;
  const hotR = await client.run(NEO.hot, { files, min: Math.max(2, floor) });
  return { source: 'neo4j', top, callers, blast, tests: testsR.rows.map((r) => r.test), hot: hotR.rows.map((r) => r.file) };
}

function render(root, slice, words, cfg) {
  const { top, callers, blast, tests, hot } = slice;
  const files = top.map((t) => t.file);
  const lessons = relevantLessons(loadLessons(root), files, words, cfg.context.lessons);
  const commits = files.length ? recentCommits(root, files, cfg.context.commits) : [];
  if (!top.length && !lessons.length) return '';

  const sections = ['[lightsout 4D context] Small slice of the codebase for this prompt. Check it against the code before relying on it.'];
  if (lessons.length) {
    sections.push('Lessons that apply (D4), follow these rules:');
    for (const l of lessons) sections.push(`- ${l.id} [${l.tags.join(', ')}]: ${l.rule}`);
  }
  if (top.length) {
    sections.push('Files and symbols (D1-D2):');
    for (const t of top) sections.push(`- ${t.file}${t.hits.length ? `: ${t.hits.join(', ')}` : ''}${hot.includes(t.file) ? ' (hot spot: changes often)' : ''}`);
    const edges = callers.filter((c) => c.callers.length).map((c) => `- ${c.file} is used by ${c.callers.join(', ')}`);
    if (edges.length) sections.push('Edges (D3), check these callers before changing behavior:', ...edges);
    if (tests.length) sections.push(`Tests that cover these files, run them: ${tests.join(', ')}`);
    if (blast.length) sections.push(`Blast radius, may break further out: ${blast.map((b) => `${b.file} (${b.hops} hops)`).join(', ')}`);
  }
  if (commits.length) sections.push('Recent commits on these files (D4):', ...commits.map((c) => `- ${c}`));

  // Enforce the token cap: lessons come first, so the least useful lines (oldest commits) drop first.
  const lines = redact(sections.join('\n')).split('\n');
  while (estimateTokens(lines.join('\n')) > cfg.context.tokenCap && lines.length > 1) lines.pop();
  return lines.join('\n');
}

/** graph.json only (sync). Used by `lightsout-harness context` and as the fallback. */
export function buildContext(root, prompt, cfg) {
  if (!isRepo(root)) return '';
  const words = promptWords(prompt);
  if (!words.size) return '';
  const { graph } = ensureGraph(root, cfg);
  return render(root, localSlice(graph, words, cfg), words, cfg);
}

/**
 * Neo4j first, under a strict time budget (graph.neo4j.contextBudgetMs, default 800 ms), then graph.json.
 * Never throws; a Neo4j failure marks it down for 30 seconds so the next prompts don't wait on it.
 */
export async function buildContextAsync(root, prompt, cfg, { client } = {}) {
  if (!isRepo(root)) return '';
  const words = promptWords(prompt);
  if (!words.size) return '';
  const n = { ...DEFAULT_CONFIG.graph.neo4j, ...((cfg.graph && cfg.graph.neo4j) || {}) };
  const c = client === undefined ? neo4jFor(root, cfg) : client;
  if (c) {
    let failure = null;
    const slice = await withBudget(
      n.contextBudgetMs,
      () =>
        neo4jSlice(c, words, cfg).catch((err) => {
          failure = err;
          return null;
        }),
      null
    );
    if (slice && slice.top.length) return render(root, slice, words, cfg);
    if (failure && failure.kind !== 'query') markDown(root, failure.kind);
    else if (!slice && !failure) markDown(root, 'timeout');
  }
  return buildContext(root, prompt, cfg);
}
