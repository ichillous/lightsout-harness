// The code graph: files (D1), symbols (D2), imports and calls (D3), and commits (D4).
// Dependency-free and incremental: each update re-reads only files whose size, time or content
// changed, and a time budget with a resume cursor lets it index 100k+ files across several updates.
// Built only from files git tracks or would track, so ignored files such as .env never get indexed.
// graph.json is the always-there fallback; when Neo4j is up, graph-sync.mjs mirrors this model into it.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { lsFiles, headSha, git } from './git.mjs';
import { CONFIG_DIR, readJson, writeJson, globMatch, DEFAULT_CONFIG } from './common.mjs';
import { redact } from './redact.mjs';

export const GRAPH_VERSION = 2;

const LANGS = {
  js: { exts: ['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.mts', '.cts', '.vue', '.svelte'] },
  py: { exts: ['.py'] },
  java: { exts: ['.java', '.kt', '.kts', '.scala', '.groovy'] },
  go: { exts: ['.go'] },
  cs: { exts: ['.cs'] },
  rb: { exts: ['.rb'] },
  php: { exts: ['.php'] },
  rs: { exts: ['.rs'] },
  c: { exts: ['.c', '.h', '.cc', '.cpp', '.hpp', '.swift', '.m'] },
  sql: { exts: ['.sql'] }
};

const EXT_TO_LANG = {};
for (const [lang, { exts }] of Object.entries(LANGS)) for (const e of exts) EXT_TO_LANG[e] = lang;

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'out', 'target', 'vendor', '.next', '.venv', 'venv', '__pycache__', 'coverage', '.lightsout', '.idea', '.gradle']);

const SYMBOL_RES = {
  js: [
    /(?:^|\n)\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/g,
    /(?:^|\n)\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/g,
    /(?:^|\n)\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/g,
    /(?:^|\n)\s*(?:export\s+)?(?:interface|type|enum)\s+([A-Za-z_$][\w$]*)/g,
    /(?:^|\n)\s{2,}(?:static\s+|async\s+|public\s+|private\s+|protected\s+)*([A-Za-z_$][\w$]*)\s*\([^)\n]*\)\s*(?::\s*[^{\n]+)?\{/g
  ],
  py: [/(?:^|\n)\s*(?:async\s+)?def\s+([A-Za-z_]\w*)/g, /(?:^|\n)\s*class\s+([A-Za-z_]\w*)/g],
  java: [
    /(?:^|\n)\s*(?:public|private|protected|internal|abstract|final|sealed|data|open|static|\s)*\s*(?:class|interface|enum|record|object)\s+([A-Za-z_]\w*)/g,
    /(?:^|\n)\s*(?:public|private|protected|static|final|synchronized|abstract|override|suspend|\s)+[\w<>[\],.? ]+\s+([a-z_]\w*)\s*\([^;{]*\)\s*(?:throws [\w., ]+)?\s*\{/g,
    /(?:^|\n)\s*(?:override\s+|private\s+|public\s+|suspend\s+)*fun\s+([A-Za-z_]\w*)/g
  ],
  go: [/(?:^|\n)func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/g, /(?:^|\n)type\s+([A-Za-z_]\w*)\s+(?:struct|interface)/g],
  cs: [
    /(?:^|\n)\s*(?:public|private|protected|internal|static|abstract|sealed|partial|\s)*\s*(?:class|interface|enum|record|struct)\s+([A-Za-z_]\w*)/g,
    /(?:^|\n)\s*(?:public|private|protected|internal|static|async|override|virtual|\s)+[\w<>[\],.? ]+\s+([A-Z]\w*)\s*\([^;{]*\)\s*\{/g
  ],
  rb: [/(?:^|\n)\s*def\s+(?:self\.)?([A-Za-z_]\w*[?!]?)/g, /(?:^|\n)\s*(?:class|module)\s+([A-Z]\w*)/g],
  php: [/(?:^|\n)\s*(?:public|private|protected|static|\s)*function\s+([A-Za-z_]\w*)/g, /(?:^|\n)\s*(?:abstract\s+|final\s+)?class\s+([A-Za-z_]\w*)/g],
  rs: [/(?:^|\n)\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([A-Za-z_]\w*)/g, /(?:^|\n)\s*(?:pub\s+)?(?:struct|enum|trait)\s+([A-Za-z_]\w*)/g],
  c: [/(?:^|\n)[\w*&<>:\s]+?\b([A-Za-z_]\w*)\s*\([^;{)]*\)\s*\{/g, /(?:^|\n)\s*(?:class|struct)\s+([A-Za-z_]\w*)/g],
  sql: [/create\s+(?:or\s+replace\s+)?(?:table|view|function|procedure)\s+(?:if\s+not\s+exists\s+)?([\w."]+)/gi]
};

const IMPORT_RES = {
  js: [/(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]/g, /import\s*\(\s*['"]([^'"]+)['"]\s*\)/g, /require\(\s*['"]([^'"]+)['"]\s*\)/g],
  py: [/(?:^|\n)\s*from\s+([\w.]+)\s+import/g, /(?:^|\n)\s*import\s+([\w.]+)/g],
  java: [/(?:^|\n)\s*import\s+(?:static\s+)?([\w.]+)/g],
  go: [/"([\w./-]+)"/g],
  cs: [/(?:^|\n)\s*using\s+([\w.]+)\s*;/g],
  rb: [/require(?:_relative)?\s+['"]([^'"]+)['"]/g],
  php: [/(?:^|\n)\s*use\s+([\w\\]+)/g],
  rs: [/(?:^|\n)\s*use\s+([\w:]+)/g],
  c: [/#include\s+["<]([^">]+)[">]/g],
  sql: []
};

const KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'function', 'constructor', 'else', 'new', 'typeof', 'await', 'super', 'this', 'main']);


const TEST_RES = [
  /(^|\/)(__tests__|tests?|specs?|testing)\//i,
  /(^|\/)(test|tests|spec)\.[a-z0-9]+$/i,
  /[._-](test|spec)s?\.[a-z0-9]+$/i,
  /(^|\/)test_[^/]+\.py$/i,
  /_test\.(go|py|rb|exs?)$/i,
  /(Tests?|Spec|IT)\.(java|kt|kts|scala|groovy|cs|swift)$/
];

export function graphPath(root) {
  return path.join(root, CONFIG_DIR, 'graph.json');
}

export function langOf(file) {
  return EXT_TO_LANG[path.extname(file).toLowerCase()] || null;
}

/** True for test files in the common layouts of every language the graph reads. */
export function isTestFile(rel) {
  const p = String(rel).replace(/\\/g, '/');
  return TEST_RES.some((re) => re.test(p));
}

/** The module a file belongs to: its folder, cut to `depth` levels (src/payments/x.js -> src/payments). */
export function moduleOf(rel, depth = 2) {
  const parts = String(rel).split('/');
  parts.pop();
  return parts.slice(0, Math.max(1, depth)).join('/') || '.';
}

export function extractSymbols(lang, text) {
  const found = new Set();
  for (const re of SYMBOL_RES[lang] || []) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text))) {
      const name = m[1];
      if (name && name.length > 1 && !KEYWORDS.has(name)) found.add(name);
      if (found.size > 400) break;
    }
  }
  return [...found];
}

export function extractImports(lang, text) {
  const found = new Set();
  for (const re of IMPORT_RES[lang] || []) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text))) {
      if (m[1]) found.add(m[1]);
      if (found.size > 200) break;
    }
  }
  return [...found];
}

function walk(root, rel, out, max) {
  if (out.length >= max) return;
  let entries;
  try {
    entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (out.length >= max) return;
    if (e.name.startsWith('.') && e.name !== '.github') continue;
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) walk(root, r, out, max);
    } else if (e.isFile()) out.push(r);
  }
}

function isSecretPath(rel, secrets) {
  const base = rel.split('/').pop();
  if ((secrets.allowGlobs || []).some((g) => globMatch(g, base))) return false;
  return (secrets.denyGlobs || []).some((g) => globMatch(g, base) || globMatch(g, rel));
}

function eligible(rel, secrets) {
  if (!langOf(rel)) return false;
  if (rel.startsWith('.claude/') || rel.split('/').some((seg) => SKIP_DIRS.has(seg))) return false;
  return !isSecretPath(rel, secrets);
}

const noExt = (p) => p.replace(/\.[^./]+$/, '');
const stemOf = (p) => noExt(p.split('/').pop());

export const JS_TRIES = ['', '.ts', '.tsx', '.js', '.mjs', '.cjs', '.jsx', '.mts', '.cts', '.vue', '.svelte', '/index.ts', '/index.tsx', '/index.js', '/index.mjs', '/index.jsx'];

/**
 * Resolves import strings to files in the graph. Relative imports resolve exactly; package-style
 * imports (Java, Python, PHP, Rust, Go) resolve by path suffix. Unresolved imports are outside code.
 */
export function makeResolver(paths) {
  const set = new Set(paths);
  const byStem = new Map();
  const byDirTail = new Map();
  for (const p of paths) {
    const s = stemOf(p);
    if (!byStem.has(s)) byStem.set(s, []);
    byStem.get(s).push(p);
    const dir = p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '';
    const tail = dir.split('/').pop();
    if (tail) {
      if (!byDirTail.has(tail)) byDirTail.set(tail, new Set());
      byDirTail.get(tail).add(dir);
    }
  }
  const suffix = (target) => {
    const cands = byStem.get(target.split('/').pop()) || [];
    return cands.filter((c) => noExt(c) === target || noExt(c).endsWith(`/${target}`)).slice(0, 3);
  };
  const filesInDir = (dir) => paths.filter((p) => p.startsWith(`${dir}/`) && !p.slice(dir.length + 1).includes('/'));
  const join = (from, spec) => path.posix.normalize(path.posix.join(path.posix.dirname(from), spec));

  return function resolve(from, lang, spec) {
    if (!spec || spec.length > 300) return [];
    if (lang === 'js') {
      let base = null;
      if (spec.startsWith('.')) base = join(from, spec);
      else if (/^[@~]\//.test(spec)) base = spec.slice(2);
      else if (spec.startsWith('/')) base = spec.slice(1);
      if (base === null) return [];
      for (const t of JS_TRIES) if (set.has(base + t)) return [base + t];
      // A .js import that points at a .ts source (TypeScript ESM style).
      for (const t of JS_TRIES) if (set.has(noExt(base) + t)) return [noExt(base) + t];
      return [];
    }
    if (lang === 'c' || lang === 'rb') {
      const rel = join(from, spec);
      for (const t of ['', '.rb']) if (set.has(rel + t)) return [rel + t];
      const target = noExt(spec.replace(/^\.\//, ''));
      return suffix(target);
    }
    if (lang === 'py') {
      let target = spec;
      if (target.startsWith('.')) {
        const dots = target.match(/^\.+/)[0].length;
        const parts = from.split('/');
        parts.pop();
        for (let i = 1; i < dots; i++) parts.pop();
        target = [...parts, ...target.slice(dots).split('.').filter(Boolean)].join('/');
      } else target = target.split('.').join('/');
      if (!target) return [];
      const hit = suffix(target);
      if (hit.length) return hit;
      return suffix(`${target}/__init__`);
    }
    if (lang === 'java' || lang === 'php') {
      const target = spec.replace(/\\/g, '/').replace(/\./g, '/').replace(/\/$/, '');
      return target.includes('/') ? suffix(target) : [];
    }
    if (lang === 'rs') {
      const parts = spec.split('::').filter((s) => s && !['crate', 'self', 'super', 'std', 'core', 'alloc'].includes(s));
      for (let n = parts.length; n > 0; n--) {
        const hit = suffix(parts.slice(0, n).join('/'));
        if (hit.length) return hit;
        const mod = suffix(`${parts.slice(0, n).join('/')}/mod`);
        if (mod.length) return mod;
      }
      return [];
    }
    if (lang === 'go') {
      if (!spec.includes('/')) return [];
      const tail = spec.split('/').pop();
      const dirs = [...(byDirTail.get(tail) || [])].filter((d) => spec === d || spec.endsWith(`/${d}`));
      return dirs.flatMap(filesInDir).filter((f) => f.endsWith('.go') && !f.endsWith('_test.go')).slice(0, 20);
    }
    return [];
  };
}

/** Files a test covers: what it imports, plus the file its name points to (FooTest -> Foo). */
function coversOf(rel, deps, files, byStemNonTest) {
  const out = new Set(deps.filter((d) => files[d] && !files[d].test));
  const stem = stemOf(rel)
    .replace(/^test_/i, '')
    .replace(/(_test|[._-]test|[._-]spec|Tests?|Spec|IT)$/i, '');
  if (stem && stem.length > 1) {
    const cands = byStemNonTest.get(stem) || [];
    if (cands.length && cands.length <= 3) for (const c of cands) out.add(c);
  }
  return [...out].slice(0, 50);
}

function identSet(text) {
  const out = new Set();
  const re = /[A-Za-z_$][\w$]*/g;
  let m;
  let n = 0;
  while ((m = re.exec(text)) && n++ < 50000) out.add(m[0]);
  return out;
}

/** Recent commits and the files each touched (D4). Subjects are redacted; no author data is kept. */
export function gitHistory(root, n = 300) {
  const out = git(root, ['log', `-n${n}`, '--no-merges', '--name-only', '--date=iso-strict', '--format=%x1e%H%x1f%h%x1f%ad%x1f%s'], { timeout: 15000 });
  if (!out) return [];
  const commits = [];
  for (const chunk of out.split('\x1e')) {
    const lines = chunk.split('\n').filter((l) => l.trim());
    if (!lines.length) continue;
    const [sha, short, date, subject = ''] = lines[0].split('\x1f');
    if (!sha) continue;
    commits.push({ sha, short, date, subject: redact(subject).slice(0, 140), files: lines.slice(1).slice(0, 300) });
  }
  return commits;
}

const sha1 = (buf) => crypto.createHash('sha1').update(buf).digest('hex').slice(0, 16);

/**
 * Bring the graph up to date. Re-reads only files whose size or time changed (then compares a content
 * hash), so a repeat run on a big repo mostly stats files. Stops at the time budget and keeps a cursor,
 * so the next update carries on where this one stopped. `only` limits the work to a few known files
 * (the edit hook uses it). `full` ignores the old graph.
 * Returns { graph, changed, removed, partial }.
 */
export function updateGraph(root, cfg = {}, { budgetMs, full = false, only = null } = {}) {
  const gcfg = { ...DEFAULT_CONFIG.graph, ...(cfg.graph || {}) };
  const secrets = { ...DEFAULT_CONFIG.secrets, ...(cfg.secrets || {}) };
  const started = Date.now();
  const budget = budgetMs ?? gcfg.budgetMs;
  const over = () => Date.now() - started > budget;
  const old = full ? null : loadGraph(root);
  const prev = old && old.version === GRAPH_VERSION && old.files && typeof old.files === 'object' ? old : null;
  const head = headSha(root);
  const norm = (p) => String(p).replace(/\\/g, '/').replace(/^\.\//, '');

  let list;
  if (only && prev) list = [...new Set([...Object.keys(prev.files), ...only.map(norm)])];
  else {
    list = lsFiles(root);
    if (!list) {
      list = [];
      walk(root, '', list, gcfg.maxFiles * 4);
    }
  }
  list = list.filter((rel) => eligible(rel, secrets)).sort();
  const capped = list.length > gcfg.maxFiles;
  if (capped) list = list.slice(0, gcfg.maxFiles);
  let order = list;
  if (prev && prev.partial && prev.cursor && !only) {
    const i = list.indexOf(prev.cursor);
    if (i > 0) order = [...list.slice(i), ...list.slice(0, i)];
  }
  const onlySet = only ? new Set(only.map(norm)) : null;

  const files = {};
  const changed = [];
  let scanPartial = false;
  let cursor = null;
  for (let i = 0; i < order.length; i++) {
    const rel = order[i];
    const was = prev && prev.files[rel];
    if (onlySet && !onlySet.has(rel) && was) {
      files[rel] = was;
      continue;
    }
    if (over()) {
      scanPartial = true;
      cursor = rel;
      for (let j = i; j < order.length; j++) if (prev && prev.files[order[j]]) files[order[j]] = prev.files[order[j]];
      break;
    }
    const abs = path.join(root, rel);
    let st;
    try {
      st = fs.statSync(abs);
    } catch {
      continue;
    }
    if (!st.isFile() || st.size > gcfg.maxFileBytes) continue;
    const mtime = Math.floor(st.mtimeMs);
    if (was && was.size === st.size && was.mtime === mtime) {
      files[rel] = was;
      continue;
    }
    let buf;
    try {
      buf = fs.readFileSync(abs);
    } catch {
      continue;
    }
    const hash = sha1(buf);
    if (was && was.hash === hash) {
      files[rel] = { ...was, size: st.size, mtime };
      continue;
    }
    const lang = langOf(rel);
    const text = buf.toString('utf8');
    files[rel] = { lang, hash, size: st.size, mtime, test: isTestFile(rel), symbols: extractSymbols(lang, text), imports: extractImports(lang, text) };
    changed.push(rel);
  }
  const removed = prev ? Object.keys(prev.files).filter((f) => !files[f]) : [];

  // Resolve imports to files (cheap, in memory) and work out what each test covers.
  const paths = Object.keys(files);
  const resolve = makeResolver(paths);
  const byStemNonTest = new Map();
  for (const p of paths) {
    if (files[p].test) continue;
    const s = stemOf(p);
    if (!byStemNonTest.has(s)) byStemNonTest.set(s, []);
    byStemNonTest.get(s).push(p);
  }
  const changedSet = new Set(changed);
  for (const rel of paths) {
    const f = files[rel];
    const deps = [...new Set(f.imports.flatMap((imp) => resolve(rel, f.lang, imp)))].filter((d) => d !== rel).slice(0, 100);
    const covers = f.test ? coversOf(rel, deps, files, byStemNonTest) : undefined;
    const sameDeps = Array.isArray(f.deps) && f.deps.join('\n') === deps.join('\n');
    const sameCovers = (f.covers || []).join('\n') === (covers || []).join('\n');
    if (sameDeps && sameCovers && !changedSet.has(rel)) continue;
    // Copy on write: the entry may be shared with the old graph.
    files[rel] = { ...f, deps, ...(covers ? { covers } : {}), ...(sameDeps && !changedSet.has(rel) ? {} : { calls: undefined }) };
    if (!covers) delete files[rel].covers;
  }

  // Calls (D3): which symbols of the files it imports a file actually uses. Needs the text again,
  // so it runs in what is left of the budget; files not done yet are finished by the next update.
  let pendingCalls = 0;
  for (const rel of paths) {
    const f = files[rel];
    if (f.calls !== undefined) continue;
    if (!f.deps || !f.deps.length) {
      files[rel] = { ...f, calls: {} };
      continue;
    }
    if (over()) {
      pendingCalls++;
      continue;
    }
    let ids;
    try {
      ids = identSet(fs.readFileSync(path.join(root, rel), 'utf8'));
    } catch {
      ids = new Set();
    }
    const calls = {};
    for (const d of f.deps) {
      const used = (files[d] ? files[d].symbols : []).filter((s) => ids.has(s)).slice(0, 25);
      if (used.length) calls[d] = used;
    }
    files[rel] = { ...f, calls };
  }
  for (const rel of paths) if (files[rel].calls === undefined) delete files[rel].calls;

  const history = prev && prev.head === head && Array.isArray(prev.history) ? prev.history : gitHistory(root, gcfg.commits || 300);
  const graph = {
    version: GRAPH_VERSION,
    head,
    builtAt: new Date().toISOString(),
    partial: scanPartial || pendingCalls > 0,
    cursor,
    capped,
    pendingCalls,
    files,
    history
  };
  return { graph, changed, removed, partial: graph.partial };
}

/** Build the whole graph from scratch, within the time budget (the graph is marked partial if it runs out). */
export function buildGraph(root, cfg = {}) {
  return updateGraph(root, cfg, { full: true }).graph;
}

export function loadGraph(root) {
  return readJson(graphPath(root), null);
}

/** Bring graph.json up to date when it is missing, old, partial or HEAD moved. Returns the graph and whether it changed. */
export function ensureGraph(root, cfg, { budgetMs } = {}) {
  const current = loadGraph(root);
  const head = headSha(root);
  if (current && current.version === GRAPH_VERSION && current.head && current.head === head && !current.partial) return { graph: current, rebuilt: false };
  const { graph } = updateGraph(root, cfg, { budgetMs });
  writeJson(graphPath(root), graph);
  return { graph, rebuilt: true };
}

const reverseCache = new WeakMap();

/** Map from a file to the files that import it. */
export function reverseDeps(graph) {
  let rev = reverseCache.get(graph);
  if (rev) return rev;
  rev = new Map();
  for (const [f, info] of Object.entries(graph.files || {})) {
    for (const d of info.deps || []) {
      if (!rev.has(d)) rev.set(d, []);
      rev.get(d).push(f);
    }
  }
  reverseCache.set(graph, rev);
  return rev;
}

/** Files that import `file`. Uses resolved imports; old graphs fall back to matching by module stem. */
export function importersOf(graph, file) {
  if (graph.version === GRAPH_VERSION) return [...(reverseDeps(graph).get(file) || [])].sort();
  const stem = path.basename(file).replace(/\.[^.]+$/, '');
  const dotted = file.replace(/\.[^.]+$/, '').split('/').join('.');
  const out = [];
  for (const [f, info] of Object.entries(graph.files)) {
    if (f === file) continue;
    if ((info.imports || []).some((imp) => imp.endsWith(`/${stem}`) || imp === stem || imp.endsWith(`.${stem}`) || dotted.endsWith(imp) || imp.endsWith(`/${stem}.js`) || imp.endsWith(`/${stem}.mjs`))) out.push(f);
  }
  return out;
}

/** Everything that could break if `files` change: importers of importers, up to `depth` hops. */
export function blastRadius(graph, files, { depth = 3, limit = 50 } = {}) {
  const rev = reverseDeps(graph);
  const seen = new Map();
  let frontier = [...files];
  for (let d = 1; d <= depth && frontier.length; d++) {
    const next = [];
    for (const f of frontier) {
      for (const imp of rev.get(f) || []) {
        if (seen.has(imp) || files.includes(imp)) continue;
        seen.set(imp, d);
        next.push(imp);
        if (seen.size >= limit) return [...seen].map(([file, hops]) => ({ file, hops }));
      }
    }
    frontier = next;
  }
  return [...seen].map(([file, hops]) => ({ file, hops }));
}

/** Test files that cover any of `files`. */
export function testsFor(graph, files) {
  const want = new Set(files);
  const out = [];
  for (const [f, info] of Object.entries(graph.files || {})) if (info.test && (info.covers || []).some((c) => want.has(c))) out.push(f);
  return out.sort();
}

/** How many recent commits touched each file. */
export function churnMap(graph) {
  const churn = new Map();
  for (const c of graph.history || []) for (const f of c.files || []) if (graph.files[f]) churn.set(f, (churn.get(f) || 0) + 1);
  return churn;
}

/** Hot spots: files that change most and files most depended on. */
export function hotSpots(graph, n = 10) {
  const churn = churnMap(graph);
  const rev = reverseDeps(graph);
  const rows = Object.keys(graph.files || {}).map((file) => ({ file, churn: churn.get(file) || 0, fanIn: (rev.get(file) || []).length }));
  const byChurn = rows.filter((r) => r.churn > 0).sort((a, b) => b.churn - a.churn || b.fanIn - a.fanIn || a.file.localeCompare(b.file)).slice(0, n);
  const byFanIn = rows.filter((r) => r.fanIn > 0).sort((a, b) => b.fanIn - a.fanIn || b.churn - a.churn || a.file.localeCompare(b.file)).slice(0, n);
  return { byChurn, byFanIn };
}
