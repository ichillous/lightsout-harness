// A small, dependency-free code graph: files (D1), symbols (D2) and imports (D3).
// Built only from files git tracks or would track, so ignored files such as .env never get indexed.
import fs from 'node:fs';
import path from 'node:path';
import { lsFiles, headSha } from './git.mjs';
import { CONFIG_DIR, readJson, writeJson, globMatch, DEFAULT_CONFIG } from './common.mjs';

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

export function graphPath(root) {
  return path.join(root, CONFIG_DIR, 'graph.json');
}

export function langOf(file) {
  return EXT_TO_LANG[path.extname(file).toLowerCase()] || null;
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

/**
 * Build the graph. Stops early when the time budget runs out (the graph is marked partial),
 * so a huge repo never stalls a session.
 */
export function buildGraph(root, cfg = {}) {
  const gcfg = { ...DEFAULT_CONFIG.graph, ...(cfg.graph || {}) };
  const secrets = { ...DEFAULT_CONFIG.secrets, ...(cfg.secrets || {}) };
  const started = Date.now();
  let list = lsFiles(root);
  if (!list) {
    list = [];
    walk(root, '', list, gcfg.maxFiles * 4);
  }
  const files = {};
  let partial = false;
  let count = 0;
  for (const rel of list) {
    const lang = langOf(rel);
    if (!lang) continue;
    if (rel.startsWith('.claude/') || rel.split('/').some((seg) => SKIP_DIRS.has(seg))) continue;
    if (isSecretPath(rel, secrets)) continue;
    if (count >= gcfg.maxFiles || Date.now() - started > gcfg.budgetMs) {
      partial = true;
      break;
    }
    let text;
    try {
      const st = fs.statSync(path.join(root, rel));
      if (st.size > gcfg.maxFileBytes) continue;
      text = fs.readFileSync(path.join(root, rel), 'utf8');
    } catch {
      continue;
    }
    files[rel] = { lang, symbols: extractSymbols(lang, text), imports: extractImports(lang, text) };
    count++;
  }
  return { version: 1, head: headSha(root), builtAt: new Date().toISOString(), partial, files };
}

export function loadGraph(root) {
  return readJson(graphPath(root), null);
}

/** Rebuild when missing or when HEAD moved. Returns the graph and whether it was rebuilt. */
export function ensureGraph(root, cfg) {
  const current = loadGraph(root);
  const head = headSha(root);
  if (current && current.head && current.head === head && !current.partial) return { graph: current, rebuilt: false };
  const graph = buildGraph(root, cfg);
  writeJson(graphPath(root), graph);
  return { graph, rebuilt: true };
}

/** Files that import `file`, matched by module stem. Cheap and good enough for a context hint. */
export function importersOf(graph, file) {
  const stem = path.basename(file).replace(/\.[^.]+$/, '');
  const dotted = file.replace(/\.[^.]+$/, '').split('/').join('.');
  const out = [];
  for (const [f, info] of Object.entries(graph.files)) {
    if (f === file) continue;
    if (info.imports.some((imp) => imp.endsWith(`/${stem}`) || imp === stem || imp.endsWith(`.${stem}`) || dotted.endsWith(imp) || imp.endsWith(`/${stem}.js`) || imp.endsWith(`/${stem}.mjs`))) out.push(f);
  }
  return out;
}
