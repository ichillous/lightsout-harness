// Shared helpers for lightsout hooks and the CLI.
// Zero dependencies. Works on macOS, Linux and Windows (Node >= 18.17).
import fs from 'node:fs';
import path from 'node:path';

export const CONFIG_DIR = '.lightsout';
export const CONFIG_FILE = 'config.json';

export const DEFAULT_CONFIG = Object.freeze({
  version: 1,
  host: 'other',
  baseBranch: 'main',
  checks: [],
  caps: { minutes: 60, usd: 20, rounds: 6 },
  models: { plan: 'opus', build: 'sonnet', scout: 'haiku', oracle: 'fable', oracleFallback: 'opus' },
  ship: 'pr-automerge',
  permissionMode: 'auto',
  engine: 'auto',
  blueprint: null,
  context: { tokenCap: 1500, lessons: 3, commits: 3, files: 5 },
  doneGate: { enabled: true, maxStrikes: 5, checkTimeoutSec: 600 },
  graph: {
    maxFiles: 200000,
    budgetMs: 4000,
    maxFileBytes: 300000,
    commits: 300,
    moduleDepth: 2,
    neo4j: {
      enabled: true,
      image: 'neo4j:2026-community',
      heap: '1G',
      pagecache: '512M',
      batchSize: 500,
      syncBudgetMs: 60000,
      queryTimeoutMs: 1500,
      contextBudgetMs: 800,
      windowsZipVersion: '2026.11.0'
    }
  },
  // Grounding: the code map before every edit, and the check for made-up imports and calls after it.
  grounding: { enabled: true, budgetMs: 250, maxGraphJsonBytes: 10_000_000, checkEdits: true },
  dashboard: { autoStart: true, port: 4747 },
  // `lightsout-harness build`: one fresh session per feature, graded by the harness.
  // Caps: `session` is per Claude session; `total` is per `build` command (a resume gets a fresh allowance).
  build: {
    maxTries: 3,
    session: { minutes: 45, usd: 10 },
    total: { minutes: 480, usd: 150, sessions: 300 },
    appStartSec: 90,
    acceptanceTimeoutSec: 90,
    acceptanceConcurrency: 4,
    installTimeoutSec: 900,
    review: true,
    hideAcceptance: false,
    models: {}
  },
  secrets: {
    denyGlobs: ['.env', '.env.*', '*.pem', '*.key', '*.p12', '*.pfx', 'id_rsa*', 'id_ed25519*', 'credentials.json', '*.keystore', '.npmrc', '.pypirc', '.netrc'],
    allowGlobs: ['.env.example', '.env.sample', '.env.template', '.env.dist'],
    passEnv: ['GH_TOKEN', 'GITHUB_TOKEN', 'BITBUCKET_TOKEN', 'BITBUCKET_USER']
  },
  protect: ['.lightsout/config.json', '.claude/settings.json', '.claude/lightsout/', '.lightsout/bin/']
});

/** Deep merge: values in `over` win; arrays are replaced, not concatenated. */
export function deepMerge(base, over) {
  if (Array.isArray(base) || Array.isArray(over)) return over === undefined ? base : over;
  if (!isObj(base)) return over === undefined ? base : over;
  if (!isObj(over)) return over === undefined ? base : over;
  const out = { ...base };
  for (const k of Object.keys(over)) out[k] = deepMerge(base[k], over[k]);
  return out;
}

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** Root of the project: the hook's CLAUDE_PROJECT_DIR, the stdin cwd, or process.cwd(). */
export function projectDir(input) {
  return process.env.CLAUDE_PROJECT_DIR || (input && input.cwd) || process.cwd();
}

export function configPath(root) {
  return path.join(root, CONFIG_DIR, CONFIG_FILE);
}

export function loadConfig(root) {
  const p = configPath(root);
  let user = {};
  try {
    user = JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    user = {};
  }
  return deepMerge(structuredClone(DEFAULT_CONFIG), user);
}

export function stateDir(root) {
  const d = path.join(root, CONFIG_DIR, 'state');
  fs.mkdirSync(d, { recursive: true });
  return d;
}

export function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

export function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

/** Read the hook's JSON input from stdin. Returns {} on empty or bad input. */
export async function readStdin() {
  if (process.stdin.isTTY) return {};
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

/** True when the npx install is present, so a plugin copy of the same hook stays quiet. */
export function pluginShouldDefer(root) {
  if (!process.env.CLAUDE_PLUGIN_ROOT) return false;
  return fs.existsSync(path.join(root, '.claude', 'lightsout', 'installed.json'));
}

/**
 * As the Claude Code plugin, note where the plugin's copy lives in .lightsout/state/harness.json
 * ("plugin"), so the repo launcher (.lightsout/bin/lightsout.mjs) finds it without searching.
 * Only in a repo that already has .lightsout/. Leaves "root" (the copy that ran init) alone.
 */
export function recordPluginRoot(root, env = process.env) {
  const plugin = env.CLAUDE_PLUGIN_ROOT;
  if (!plugin || !fs.existsSync(path.join(plugin, 'cli', 'lightsout-harness.js'))) return false;
  if (!fs.existsSync(path.join(root, CONFIG_DIR))) return false;
  const file = path.join(root, CONFIG_DIR, 'state', 'harness.json');
  const cur = readJson(file, {}) || {};
  const abs = path.resolve(plugin);
  if (cur.plugin === abs) return false;
  writeJson(file, { ...cur, plugin: abs });
  return true;
}

/**
 * Run a hook body and fail open: any crash exits 0 with no output,
 * so a broken harness never blocks the person or the factory.
 */
export async function runHook(name, body, { first } = {}) {
  try {
    const input = await readStdin();
    const root = projectDir(input);
    // `first` runs even when the plugin steps aside for the repo's own copy. It must never throw.
    if (first) {
      try {
        first(input, root);
      } catch {
        // ignore
      }
    }
    if (pluginShouldDefer(root)) process.exit(0);
    await body(input, root);
    process.exit(0);
  } catch (err) {
    try {
      const root = projectDir({});
      const logFile = path.join(root, CONFIG_DIR, 'state', 'hook-errors.log');
      fs.mkdirSync(path.dirname(logFile), { recursive: true });
      fs.appendFileSync(logFile, `${new Date().toISOString()} ${name}: ${err && err.stack ? err.stack : err}\n`);
    } catch {
      // ignore: failing open means never failing loudly
    }
    process.exit(0);
  }
}

export function estimateTokens(text) {
  return Math.ceil(String(text).length / 4);
}

export function toPosix(p) {
  return p.split(path.sep).join('/');
}

/** Minimal glob match for basenames and relative paths: supports * and ?. */
export function globMatch(glob, value) {
  const re = new RegExp(
    '^' +
      glob
        .split('')
        .map((ch) => (ch === '*' ? '[^/]*' : ch === '?' ? '[^/]' : ch.replace(/[.+^${}()|[\]\\]/g, '\\$&')))
        .join('') +
      '$',
    'i'
  );
  return re.test(value);
}
