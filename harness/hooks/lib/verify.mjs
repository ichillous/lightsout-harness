// The grounding checker: after Claude writes code, look for references to things that do not exist.
//   missing-file     a relative import of a file that is not in the repo
//   missing-package  a package import that is not in package.json, a lockfile, node_modules or the standard library
//   missing-export   a named import that the imported file does not define
//   undefined-call   a call of a plain name that nothing in the file defines or imports, and that is no global
// Precision over recall: it only flags what it can prove from the files on disk, so a flag is worth fixing.
// JavaScript/TypeScript get every check; Python gets the import checks; other languages are not checked.
// Pure functions plus small file reads. Never throws to its callers: hooks wrap it and fail open.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { builtinModules } from 'node:module';
import { langOf, JS_TRIES } from './graph.mjs';
import { CONFIG_DIR, readJson, writeJson } from './common.mjs';
import { lightsoutCommand } from './cli-command.mjs';

const MAX_READ = 1_000_000;

// ---------- text helpers ----------

const REGEX_AFTER_WORD = new Set(['return', 'typeof', 'case', 'in', 'of', 'new', 'delete', 'void', 'throw', 'instanceof', 'yield', 'await', 'else', 'do']);

/**
 * Mask code so pattern matching sees only real code: comments become spaces, the insides of strings,
 * template text and regex literals become spaces (their quotes and slashes stay, and `${...}` inside a
 * template stays code). Length and line breaks are kept, so positions match the original text.
 */
export function mask(text, { lang = 'js' } = {}) {
  const s = String(text);
  if (lang === 'py') {
    return s.replace(/#[^\n]*|([rbuf]{0,2})("""|\'\'\')[\s\S]*?\2|([rbuf]{0,2})(['"])(?:\\.|(?!\4)[^\\\n])*\4/gi, (m) => {
      if (m.startsWith('#')) return m.replace(/[^\n]/g, ' ');
      const q = m.match(/("""|\'\'\'|['"])/);
      const open = m.indexOf(q[1]) + q[1].length;
      return m.slice(0, open) + m.slice(open, m.length - q[1].length).replace(/[^\n]/g, ' ') + q[1];
    });
  }
  const out = s.split('');
  const n = s.length;
  const blankRange = (a, b) => {
    for (let k = a; k < b; k++) if (out[k] !== '\n') out[k] = ' ';
  };
  const braces = []; // for each open template expression, the brace depth when it opened
  let depth = 0;
  let i = 0;
  let prev = ''; // last significant code character
  let prevWord = '';
  const scanTemplate = (from) => {
    // from points just after a backtick or a closing } of an expression; returns where code resumes.
    let k = from;
    while (k < n) {
      if (s[k] === '\\') {
        k += 2;
        continue;
      }
      if (s[k] === '`') {
        blankRange(from, k);
        return k + 1;
      }
      if (s[k] === '$' && s[k + 1] === '{') {
        blankRange(from, k);
        braces.push(depth);
        depth++;
        return k + 2;
      }
      k++;
    }
    blankRange(from, n);
    return n;
  };
  while (i < n) {
    const c = s[i];
    const d = s[i + 1];
    if (c === '/' && d === '/') {
      const e = s.indexOf('\n', i);
      const end = e === -1 ? n : e;
      blankRange(i, end);
      i = end;
      continue;
    }
    if (c === '/' && d === '*') {
      const e = s.indexOf('*/', i + 2);
      const end = e === -1 ? n : e + 2;
      blankRange(i, end);
      i = end;
      continue;
    }
    if (c === "'" || c === '"') {
      let k = i + 1;
      while (k < n && s[k] !== c && s[k] !== '\n') k += s[k] === '\\' ? 2 : 1;
      blankRange(i + 1, Math.min(k, n));
      i = k + 1;
      prev = c;
      prevWord = '';
      continue;
    }
    if (c === '`') {
      i = scanTemplate(i + 1);
      prev = '`';
      prevWord = '';
      continue;
    }
    if (c === '/') {
      const regexOk = !prev || '(,=:[!&|?{};+-*%<>~^'.includes(prev) || REGEX_AFTER_WORD.has(prevWord);
      if (regexOk) {
        let k = i + 1;
        let cls = false;
        while (k < n && s[k] !== '\n') {
          if (s[k] === '\\') {
            k += 2;
            continue;
          }
          if (s[k] === '[') cls = true;
          else if (s[k] === ']') cls = false;
          else if (s[k] === '/' && !cls) break;
          k++;
        }
        if (s[k] === '/') {
          blankRange(i + 1, k);
          i = k + 1;
          while (i < n && /[a-z]/i.test(s[i])) i++;
          prev = '/';
          prevWord = '';
          continue;
        }
      }
    }
    if (c === '{') depth++;
    else if (c === '}') {
      if (braces.length && braces[braces.length - 1] === depth - 1) {
        braces.pop();
        depth--;
        i = scanTemplate(i + 1);
        prev = '`';
        prevWord = '';
        continue;
      }
      depth--;
    }
    if (/[A-Za-z_$]/.test(c)) {
      let k = i;
      while (k < n && /[\w$]/.test(s[k])) k++;
      prevWord = s.slice(i, k);
      prev = 'a';
      i = k;
      continue;
    }
    if (!/\s/.test(c)) {
      prev = c;
      prevWord = '';
    }
    i++;
  }
  return out.join('');
}

/** Comments and string contents blanked (compat name). */
export function blank(text, { lang = 'js' } = {}) {
  return mask(text, { lang });
}

const lineAt = (text, index) => String(text).slice(0, index).split('\n').length;

function readText(abs) {
  try {
    const st = fs.statSync(abs);
    if (!st.isFile() || st.size > MAX_READ) return null;
    return fs.readFileSync(abs, 'utf8');
  } catch {
    return null;
  }
}

/** Names the person allowed on purpose: `// lightsout-allow: name1 name2 (why)` anywhere in the file. */
export function allowedNames(text) {
  const out = new Set();
  for (const m of String(text).matchAll(/lightsout-allow:?\s+([^\n]*)/g)) for (const w of m[1].split(/[\s,]+/)) if (/^[@\w$./:#-]+$/.test(w)) out.add(w);
  return out;
}

// ---------- JavaScript / TypeScript ----------

const JS_KEYWORDS = new Set(
  'if for while switch catch return typeof function super import await yield void delete in of new case do else try with class extends constructor async get set static throw finally instanceof let const var this export default from as type interface enum declare namespace module require satisfies keyof readonly abstract implements private public protected'.split(' ')
);
const BROWSER_AND_TEST_GLOBALS = 'EventSource window document navigator location history localStorage sessionStorage alert confirm prompt fetch requestAnimationFrame cancelAnimationFrame getComputedStyle matchMedia customElements HTMLElement Element Node Event CustomEvent KeyboardEvent MouseEvent FormData Headers Request Response Blob File FileReader Image Audio WebSocket Worker XMLHttpRequest IntersectionObserver MutationObserver ResizeObserver require module exports __dirname __filename describe it test expect beforeEach afterEach beforeAll afterAll before after suite setup teardown jest vi cy context'.split(' ');
let globalsCache = null;
function jsGlobals() {
  if (globalsCache) return globalsCache;
  globalsCache = new Set([...Object.getOwnPropertyNames(globalThis), ...BROWSER_AND_TEST_GLOBALS]);
  return globalsCache;
}
// node:test, node:sqlite and node:sea exist only with the node: prefix, so builtinModules may leave them out.
const BUILTINS = new Set([...builtinModules.flatMap((m) => [m, m.replace(/^node:/, '')]), 'test', 'test/reporters', 'sqlite', 'sea']);

/** Every import in JS/TS code: { spec, names: [{ imported, local }], ns, def, index }. */
export function jsImports(text) {
  const code = mask(text);
  const out = [];
  const add = (spec, clause, index) => {
    const entry = { spec, names: [], ns: null, def: null, index };
    if (clause) {
      let c = clause.replace(/^type\s+/, '').trim();
      const ns = c.match(/\*\s*as\s+([\w$]+)/);
      if (ns) entry.ns = ns[1];
      const braces = c.match(/\{([\s\S]*)\}/);
      if (braces) {
        for (const part of braces[1].split(',')) {
          const p = part.trim().replace(/^type\s+/, '');
          if (!p) continue;
          const [imported, local] = p.split(/\s+as\s+|\s*:\s*/).map((s) => s.trim());
          if (/^[\w$]+$/.test(imported)) entry.names.push({ imported, local: local && /^[\w$]+$/.test(local) ? local : imported });
        }
        c = c.replace(/\{[\s\S]*\}/, '');
      }
      const def = c.replace(/\*\s*as\s+[\w$]+/, '').replace(/,/g, ' ').trim();
      if (/^[\w$]+$/.test(def)) entry.def = def;
    }
    out.push(entry);
  };
  const spec = (m, g) => String(text).slice(m.indices[g][0], m.indices[g][1]);
  let m;
  const fromRe = /\bimport\s+(?!\()((?:type\s+)?[^;'"`]*?)\s*\bfrom\s*(['"])([^'"\n]+)\2/dg;
  while ((m = fromRe.exec(code))) add(spec(m, 3), m[1], m.index);
  const bareRe = /\bimport\s*(['"])([^'"\n]+)\1/dg;
  while ((m = bareRe.exec(code))) add(spec(m, 2), '', m.index);
  const reexRe = /\bexport\s+(?:type\s+)?(\{[^}]*\}|\*(?:\s*as\s+[\w$]+)?)\s*from\s*(['"])([^'"\n]+)\2/dg;
  while ((m = reexRe.exec(code))) add(spec(m, 3), m[1].startsWith('*') ? '' : m[1], m.index);
  const reqRe = /\b(?:const|let|var)\s+(\{[^}]*\}|[\w$]+)\s*=\s*require\(\s*(['"])([^'"\n]+)\2\s*\)/dg;
  const seenReq = new Set();
  while ((m = reqRe.exec(code))) {
    seenReq.add(m.index + m[0].indexOf('require('));
    add(spec(m, 3), m[1], m.index);
  }
  const anyReq = /\brequire\(\s*(['"])([^'"\n]+)\1\s*\)/dg;
  while ((m = anyReq.exec(code))) if (!seenReq.has(m.index)) add(spec(m, 2), '', m.index);
  const dyn = /\bimport\(\s*(['"])([^'"\n]+)\1\s*\)/dg;
  while ((m = dyn.exec(code))) add(spec(m, 2), '', m.index);
  return out;
}

/** What a JS/TS file defines at any level, and whether it re-exports everything (then names can't be checked). */
export function jsDefinitions(text) {
  const code = blank(text);
  const names = new Set();
  let m;
  const decl = /\b(?:function\s*\*?|class|const|let|var|type|interface|enum|namespace|module)\s+([A-Za-z_$][\w$]*)/g;
  while ((m = decl.exec(code))) names.add(m[1]);
  const destr = /\b(?:const|let|var)\s*[{[]([^}\]=]*)[}\]]\s*=/g;
  while ((m = destr.exec(code))) for (const p of m[1].split(',')) {
    const local = p.split(':').pop().split('=')[0].replace(/\.\.\./, '').trim();
    if (/^[\w$]+$/.test(local)) names.add(local);
  }
  const lists = /\bexport\s*(?:type\s*)?\{([^}]*)\}/g;
  while ((m = lists.exec(code))) for (const p of m[1].split(',')) {
    const as = p.trim().split(/\s+as\s+/).pop().trim();
    if (/^[\w$]+$/.test(as)) names.add(as);
  }
  const cjs = /\b(?:module\.)?exports\.([\w$]+)\s*=/g;
  while ((m = cjs.exec(code))) names.add(m[1]);
  const cjsObj = /\bmodule\.exports\s*=\s*\{([^}]*)\}/g;
  while ((m = cjsObj.exec(code))) for (const p of m[1].split(',')) {
    const k = p.split(':')[0].trim();
    if (/^[\w$]+$/.test(k)) names.add(k);
  }
  for (const imp of jsImports(text)) {
    for (const n of imp.names) names.add(n.local);
    if (imp.def) names.add(imp.def);
    if (imp.ns) names.add(imp.ns);
  }
  const opaque = /\bexport\s*\*\s*from\b/.test(code) || /\bmodule\.exports\s*=\s*(?!\{)/.test(code);
  return { names, opaque };
}

/** Resolve a relative (or ~/ @/ root-anchored) JS import to a file on disk. Returns the repo path or null. */
export function resolveJsFile(root, fromRel, spec) {
  let base;
  if (spec.startsWith('.')) base = path.posix.normalize(path.posix.join(path.posix.dirname(fromRel), spec));
  else if (spec.startsWith('/')) base = spec.slice(1);
  else return null;
  const noExt = base.replace(/\.[^./]+$/, '');
  for (const cand of [...JS_TRIES.map((t) => base + t), ...JS_TRIES.map((t) => noExt + t)]) {
    try {
      if (fs.statSync(path.join(root, cand)).isFile()) return cand;
    } catch {
      // try the next one
    }
  }
  return null;
}

/** Package name of a bare import: 'lodash/fp' -> 'lodash', '@a/b/c' -> '@a/b'. */
export function packageName(spec) {
  const parts = spec.split('/');
  return spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
}

function aliasPrefixes(root, ctx) {
  if (ctx.aliases) return ctx.aliases;
  const out = ['~/', '@/', '#'];
  for (const f of ['tsconfig.json', 'jsconfig.json', 'tsconfig.base.json']) {
    const text = readText(path.join(root, f));
    if (!text) continue;
    const paths = text.match(/"paths"\s*:\s*\{([\s\S]*?)\}\s*[,}]/);
    if (paths) for (const m of paths[1].matchAll(/"([^"]+)"\s*:/g)) out.push(m[1].replace(/\*.*$/, ''));
  }
  ctx.aliases = out.filter(Boolean);
  return ctx.aliases;
}

/** Package names the JS project declares: every package.json from the file's folder up to the root, plus lockfiles. */
function jsKnown(root, fromRel, ctx) {
  ctx.pkgCache = ctx.pkgCache || new Map();
  const names = new Set();
  let any = false;
  let dir = path.posix.dirname(fromRel);
  for (let i = 0; i < 40; i++) {
    const key = dir === '.' ? '' : dir;
    if (!ctx.pkgCache.has(key)) {
      const pj = readJson(path.join(root, key, 'package.json'), null);
      ctx.pkgCache.set(key, pj);
    }
    const pj = ctx.pkgCache.get(key);
    if (pj && typeof pj === 'object') {
      any = true;
      if (pj.name) names.add(pj.name);
      for (const k of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) for (const n of Object.keys(pj[k] || {})) names.add(n);
    }
    if (!key) break;
    dir = path.posix.dirname(dir);
  }
  if (ctx.locks === undefined) ctx.locks = ['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock'].map((f) => readText(path.join(root, f))).filter(Boolean);
  return { names, any: any || ctx.locks.length > 0 };
}

function inLock(locks, name) {
  const pats = [`node_modules/${name}"`, `\n${name}@`, `\n"${name}@`, `/${name}@`, `\n  ${name}:`, `'${name}'`, `"${name}":`];
  return locks.some((t) => pats.some((p) => t.includes(p)));
}

function checkJs(root, rel, text, ctx) {
  const flags = [];
  const code = blank(text);
  const defs = jsDefinitions(text);
  const imports = jsImports(text);
  const aliases = aliasPrefixes(root, ctx);
  const nsTargets = new Map();
  for (const imp of imports) {
    const spec = imp.spec;
    const line = lineAt(text, imp.index);
    if (spec.startsWith('.') || (spec.startsWith('/') && !spec.startsWith('//'))) {
      const target = resolveJsFile(root, rel, spec);
      if (!target) {
        flags.push({ kind: 'missing-file', name: spec, line, message: `imports "${spec}", but no such file exists in the repo` });
        continue;
      }
      if (!langOf(target) || langOf(target) !== 'js') continue;
      const ttext = readText(path.join(root, target));
      if (ttext === null) continue;
      const tdefs = jsDefinitions(ttext);
      if (imp.ns) nsTargets.set(imp.ns, { target, tdefs });
      if (tdefs.opaque) continue;
      for (const n of imp.names) {
        if (n.imported === 'default' || tdefs.names.has(n.imported)) continue;
        flags.push({ kind: 'missing-export', name: n.imported, line, message: `imports { ${n.imported} } from "${spec}", but ${target} does not define ${n.imported}` });
      }
      continue;
    }
    if (/^[a-z][\w+.-]*:/i.test(spec)) {
      // node:x, bun:x, virtual:x, https:... Only node: is checked.
      if (spec.startsWith('node:') && !BUILTINS.has(spec.slice(5).split('/')[0]) && !BUILTINS.has(spec.slice(5))) flags.push({ kind: 'missing-package', name: spec, line, message: `imports "${spec}", which is not a Node built-in module` });
      continue;
    }
    if (aliases.some((a) => spec.startsWith(a))) continue;
    const pkg = packageName(spec);
    if (BUILTINS.has(pkg) || BUILTINS.has(spec)) continue;
    const known = jsKnown(root, rel, ctx);
    if (!known.any) continue; // no package.json anywhere: nothing to check against
    if (known.names.has(pkg) || inLock(ctx.locks, pkg)) continue;
    if (fs.existsSync(path.join(root, 'node_modules', pkg))) continue;
    flags.push({ kind: 'missing-package', name: pkg, line, message: `imports "${spec}", but ${pkg} is not in package.json, a lockfile or node_modules` });
  }

  // Calls of plain names that nothing defines or imports.
  const globals = jsGlobals();
  const callRe = /(^|[^\w$.])(?:new\s+)?([A-Za-z_$][\w$]*)\s*(?:<[^<>()\n]*>)?\s*\(/g;
  const seen = new Set();
  let m;
  while ((m = callRe.exec(code))) {
    const name = m[2];
    if (seen.has(name) || JS_KEYWORDS.has(name) || globals.has(name) || defs.names.has(name)) continue;
    seen.add(name);
    if (isBound(code, name)) continue;
    const at = m.index + m[1].length;
    flags.push({ kind: 'undefined-call', name, line: lineAt(text, at), message: `calls ${name}(), but nothing named ${name} is defined or imported in this file, and it is not a global` });
  }
  // ns.member() where ns is `import * as ns` from a repo file.
  for (const [ns, { target, tdefs }] of nsTargets) {
    if (tdefs.opaque) continue;
    const re = new RegExp(`(^|[^\\w$.])${ns.replace(/\$/g, '\\$')}\\.([A-Za-z_$][\\w$]*)`, 'g');
    const done = new Set();
    while ((m = re.exec(code))) {
      const member = m[2];
      if (done.has(member) || tdefs.names.has(member) || member === 'default') continue;
      done.add(member);
      flags.push({ kind: 'missing-export', name: member, line: lineAt(text, m.index), message: `uses ${ns}.${member}, but ${target} does not define ${member}` });
    }
  }
  return flags;
}

/** True when `name` shows up somewhere in the code other than as a free call: a parameter, a variable, a property key, a definition. */
function isBound(code, name) {
  const re = new RegExp(`(^|[^\\w$])(${name.replace(/\$/g, '\\$')})(?![\\w$])`, 'g');
  let m;
  while ((m = re.exec(code))) {
    const start = m.index + m[1].length;
    const before = code.slice(Math.max(0, start - 12), start);
    if (/\.\s*$/.test(before)) continue; // obj.name: a property, says nothing
    const after = code.slice(start + name.length, start + name.length + 200);
    if (!/^\s*(?:<[^<>()\n]*>)?\s*\(/.test(after)) return true; // used as a value, parameter, key or declaration
    if (/\b(?:function\s*\*?|class|get|set|async|static)\s*$/.test(before)) return true; // function name(
    // Method shorthand: name(args) { ... } inside a class or object literal.
    const close = matchParen(after);
    if (close !== -1 && /^\s*(?::\s*[^{;\n]+)?\{/.test(after.slice(close + 1))) return true;
  }
  return false;
}

function matchParen(s) {
  const open = s.indexOf('(');
  if (open === -1) return -1;
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    if (s[i] === '(') depth++;
    else if (s[i] === ')' && --depth === 0) return i;
  }
  return -1;
}

// ---------- Python ----------

const PY_STDLIB = new Set(
  '__future__ abc argparse array ast asyncio base64 bisect builtins bz2 calendar cmath codecs collections colorsys concurrent configparser contextlib contextvars copy csv ctypes dataclasses datetime decimal difflib dis email enum errno faulthandler fcntl filecmp fnmatch fractions ftplib functools gc getopt getpass gettext glob gzip hashlib heapq hmac html http imaplib importlib inspect io ipaddress itertools json keyword linecache locale logging lzma math mimetypes multiprocessing netrc numbers operator os pathlib pickle pkgutil platform plistlib pprint profile pstats queue random re resource sched secrets select selectors shelve shlex shutil signal site smtplib socket socketserver sqlite3 ssl stat statistics string struct subprocess sys sysconfig tarfile tempfile textwrap threading time timeit tkinter token tokenize tomllib trace traceback types typing typing_extensions unicodedata unittest urllib uuid venv warnings weakref webbrowser winreg wsgiref xml xmlrpc zipfile zipimport zlib zoneinfo'.split(' ')
);
const PY_ALIASES = { yaml: 'pyyaml', cv2: 'opencv-python', sklearn: 'scikit-learn', PIL: 'pillow', bs4: 'beautifulsoup4', dateutil: 'python-dateutil', dotenv: 'python-dotenv', jwt: 'pyjwt', google: 'google', attr: 'attrs', magic: 'python-magic', serial: 'pyserial', usb: 'pyusb' };

function pyKnown(root, ctx) {
  if (ctx.py) return ctx.py;
  const files = ['requirements.txt', 'requirements-dev.txt', 'requirements/base.txt', 'pyproject.toml', 'Pipfile', 'setup.py', 'setup.cfg', 'poetry.lock', 'uv.lock', 'Pipfile.lock'];
  const text = files.map((f) => readText(path.join(root, f)) || '').join('\n').toLowerCase().replace(/_/g, '-');
  ctx.py = { text, any: text.trim().length > 0 };
  return ctx.py;
}

function resolvePy(root, fromRel, spec) {
  let parts;
  if (spec.startsWith('.')) {
    const dots = spec.match(/^\.+/)[0].length;
    const base = fromRel.split('/');
    base.pop();
    for (let i = 1; i < dots; i++) base.pop();
    parts = [...base, ...spec.slice(dots).split('.').filter(Boolean)];
  } else parts = spec.split('.');
  const rel = parts.join('/');
  const roots = spec.startsWith('.') ? [''] : ['', 'src/', 'app/', 'lib/'];
  for (const r of roots) for (const cand of [`${r}${rel}.py`, `${r}${rel}/__init__.py`]) if (fs.existsSync(path.join(root, cand))) return cand;
  if (roots.some((r) => fs.existsSync(path.join(root, `${r}${rel}`)))) return `${rel}/`; // a package folder with no __init__.py
  return null;
}

function pyDefinitions(text) {
  const code = blank(text, { lang: 'py' });
  const names = new Set();
  for (const m of code.matchAll(/(?:^|\n)\s*(?:async\s+)?(?:def|class)\s+([A-Za-z_]\w*)/g)) names.add(m[1]);
  for (const m of code.matchAll(/(?:^|\n)([A-Za-z_]\w*)\s*(?::[^=\n]+)?=/g)) names.add(m[1]);
  for (const m of code.matchAll(/(?:^|\n)\s*(?:from\s+\S+\s+)?import\s+([^\n]+)/g))
    for (const p of m[1].replace(/[()]/g, '').split(',')) {
      const n = p.trim().split(/\s+as\s+/).pop().trim();
      if (/^[A-Za-z_]\w*$/.test(n)) names.add(n);
    }
  return { names, opaque: /import\s+\*/.test(code) || /__getattr__/.test(code) };
}

function checkPy(root, rel, text, ctx) {
  const flags = [];
  const code = blank(text, { lang: 'py' });
  const known = pyKnown(root, ctx);
  const check = (spec, names, index) => {
    const line = lineAt(text, index + (code[index] === '\n' ? 1 : 0));
    const top = spec.replace(/^\.+/, '').split('.')[0];
    const target = resolvePy(root, rel, spec);
    if (spec.startsWith('.')) {
      if (!target) return flags.push({ kind: 'missing-file', name: spec, line, message: `imports from "${spec}", but no such module exists next to ${rel}` });
    } else if (!target) {
      if (PY_STDLIB.has(top) || !known.any) return;
      const dist = (PY_ALIASES[top] || top).toLowerCase().replace(/_/g, '-');
      if (known.text.includes(dist) || known.text.includes(top.toLowerCase())) return;
      return flags.push({ kind: 'missing-package', name: top, line, message: `imports ${top}, but it is not in the standard library, the repo, or the project's requirements` });
    }
    if (!names.length || !target || target.endsWith('/')) return;
    const ttext = readText(path.join(root, target));
    if (ttext === null) return;
    const tdefs = pyDefinitions(ttext);
    if (tdefs.opaque) return;
    for (const n of names) {
      if (tdefs.names.has(n)) continue;
      const sub = resolvePy(root, rel, `${spec}${spec.endsWith('.') ? '' : '.'}${n}`);
      if (sub) continue; // `from pkg import submodule`
      flags.push({ kind: 'missing-export', name: n, line, message: `imports ${n} from ${spec}, but ${target} does not define ${n}` });
    }
  };
  for (const m of code.matchAll(/(?:^|\n)[ \t]*from\s+([.\w]+)\s+import\s+(\([^)]*\)|[^\n]+)/g)) {
    const names = m[2].replace(/[()]/g, '').split(',').map((p) => p.trim().split(/\s+as\s+/)[0].trim()).filter((n) => /^[A-Za-z_]\w*$/.test(n));
    check(m[1], names, m.index);
  }
  for (const m of code.matchAll(/(?:^|\n)[ \t]*import\s+([\w., \t]+)/g)) for (const p of m[1].split(',')) {
    const mod = p.trim().split(/\s+as\s+/)[0].trim();
    if (/^[\w.]+$/.test(mod)) check(mod, [], m.index);
  }
  return flags;
}

// ---------- entry points ----------

/** Check one file's text. Returns a list of flags; [] for languages it does not check. */
export function checkFile(root, rel, text, ctx = {}) {
  const lang = langOf(rel);
  let flags = [];
  if (lang === 'js' && !/\.(vue|svelte)$/.test(rel)) flags = checkJs(root, rel, text, ctx);
  else if (lang === 'py') flags = checkPy(root, rel, text, ctx);
  else return [];
  const allow = allowedNames(text);
  return flags.filter((f) => !allow.has(f.name)).map((f) => ({ ...f, file: rel, key: `${f.kind}:${f.name}` }));
}

/** The text an edit adds: new_string(s) for Edit and MultiEdit, content for Write. */
export function addedText(toolName, input = {}) {
  if (toolName === 'Write') return String(input.content || '');
  if (toolName === 'MultiEdit') return (input.edits || []).map((e) => String((e && e.new_string) || '')).join('\n');
  return String(input.new_string || '');
}

/** The file as it would be after an edit (for the check before writing). Null when it can't be worked out. */
export function proposedText(root, toolName, input = {}) {
  const abs = path.isAbsolute(input.file_path || '') ? input.file_path : path.join(root, input.file_path || '');
  if (toolName === 'Write') return String(input.content || '');
  const cur = readText(abs);
  if (cur === null) return null;
  const edits = toolName === 'MultiEdit' ? input.edits || [] : [input];
  let out = cur;
  for (const e of edits) {
    if (!e || typeof e.old_string !== 'string' || !out.includes(e.old_string)) return null;
    out = e.replace_all ? out.split(e.old_string).join(String(e.new_string || '')) : out.replace(e.old_string, () => String(e.new_string || ''));
  }
  return out;
}

/** Keep only flags about what this edit added (or that were already open for this file), so old code is not blamed. */
export function relevantFlags(flags, added, previous = []) {
  const prevKeys = new Set(previous.map((f) => f.key));
  return flags.filter((f) => prevKeys.has(f.key) || String(added).includes(f.name));
}

// ---------- open flags, one small file per source file (hooks run in parallel) ----------

export const flagsDir = (root) => path.join(root, CONFIG_DIR, 'state', 'flags');
const flagFile = (root, rel) => path.join(flagsDir(root), `${crypto.createHash('sha1').update(rel).digest('hex').slice(0, 16)}.json`);

export function readFlags(root, rel) {
  const d = readJson(flagFile(root, rel), null);
  return d && Array.isArray(d.flags) ? d.flags : [];
}

export function saveFlags(root, rel, flags) {
  const f = flagFile(root, rel);
  if (!flags.length) {
    fs.rmSync(f, { force: true });
    return;
  }
  writeJson(f, { file: rel, at: new Date().toISOString(), flags });
}

/** Every open flag in the repo, checked again against the files as they are now. Fixed ones are dropped. */
export function recheckFlags(root) {
  const out = [];
  let names = [];
  try {
    names = fs.readdirSync(flagsDir(root)).filter((n) => n.endsWith('.json'));
  } catch {
    return out;
  }
  const ctx = {};
  for (const n of names) {
    const d = readJson(path.join(flagsDir(root), n), null);
    if (!d || !d.file) {
      fs.rmSync(path.join(flagsDir(root), n), { force: true });
      continue;
    }
    const text = readText(path.join(root, d.file));
    let still = [];
    if (text !== null) {
      try {
        const now = new Set(checkFile(root, d.file, text, ctx).map((f) => f.key));
        still = (d.flags || []).filter((f) => now.has(f.key));
      } catch {
        still = []; // a checker error never blocks anyone
      }
    }
    saveFlags(root, d.file, still);
    out.push(...still);
  }
  return out;
}

/** Short text for Claude: one line per flag, and what to do. */
export function formatFlags(flags, { hints = {}, root } = {}) {
  if (!flags.length) return '';
  const lines = flags.slice(0, 20).map((f) => `- ${f.file}:${f.line} ${f.message}${hints[f.name] ? ` (${hints[f.name]})` : ''}`);
  if (flags.length > 20) lines.push(`- ...and ${flags.length - 20} more`);
  return [
    `[lightsout grounding check] ${flags.length} reference(s) to things that do not exist in this repo:`,
    ...lines,
    `Fix each one: import the real name from the file that defines it (the code graph and \`${lightsoutCommand('context "<name>"', { dir: root })}\` show where), create what is missing, or add the package to package.json / requirements. If the checker is wrong, add a comment \`lightsout-allow: <name> <why>\` in that file.`
  ].join('\n');
}

/** Open flags as one failing check, in the shape runChecks uses, for the done gate and the run loop. */
export function flagsCheckResult(flags, root) {
  return { name: 'grounding check', cmd: 'lightsout grounding check: imports and calls must point at code that exists', ok: false, code: 1, tail: formatFlags(flags, { root }) };
}
