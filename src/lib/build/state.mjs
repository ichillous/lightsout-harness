// The build's memory on disk, in .lightsout/build/. Everything a fresh session (or a resumed
// build after a crash) needs is here, so no step depends on what one Claude session remembers.
//   spec.md        what to build, with a "Done when" section (the done contract)
//   features.json  the feature list. Only the harness changes a feature's status.
//   progress.md    the handoff log every session reads first
//   decisions.md   why things were done the way they were
//   app.json       how to install, start and health-check the app, and the project checks
//   state.json     phase, current feature, totals, sessions (not committed)
//   acceptance/    the checks the harness runs against the running app (locked for builders)
import fs from 'node:fs';
import path from 'node:path';
import { readJson, writeJson } from '../../../harness/hooks/lib/common.mjs';

export const BUILD_DIR = '.lightsout/build';
export const STATUSES = ['pending', 'building', 'passed', 'failed', 'blocked'];
export const PHASES = ['spec', 'acceptance', 'build', 'finish', 'done'];
export const STATE_VERSION = 1;

export function buildPaths(root) {
  const dir = path.join(root, BUILD_DIR);
  return {
    dir,
    rel: BUILD_DIR,
    spec: path.join(dir, 'spec.md'),
    features: path.join(dir, 'features.json'),
    progress: path.join(dir, 'progress.md'),
    decisions: path.join(dir, 'decisions.md'),
    app: path.join(dir, 'app.json'),
    state: path.join(dir, 'state.json'),
    report: path.join(dir, 'REPORT.md'),
    acceptance: path.join(dir, 'acceptance'),
    lib: path.join(dir, 'acceptance', '_lib.mjs'),
    logs: path.join(dir, 'logs'),
    gitignore: path.join(dir, '.gitignore')
  };
}

/** Files a builder session may read but never change. Relative, posix. */
export const LOCKED_FOR_BUILDER = [`${BUILD_DIR}/acceptance/`, `${BUILD_DIR}/features.json`, `${BUILD_DIR}/state.json`, `${BUILD_DIR}/app.json`];

export function acceptanceScript(id) {
  return `${BUILD_DIR}/acceptance/${id}.mjs`;
}

const PROGRESS_HEADER = `# Progress log

Every build session reads this first, then \`git log --oneline -20\`.
Each session ends by adding a short note: what it did, which files, how to check it, what is next.
The harness adds a line after it checks each feature.
`;

const DECISIONS_HEADER = `# Decision log

One line per decision: the date, what was decided, and why. Newest at the bottom.
`;

/** Make the folder and its starter files. Safe to call again. */
export function ensureBuildDir(root) {
  const p = buildPaths(root);
  fs.mkdirSync(p.acceptance, { recursive: true });
  fs.mkdirSync(p.logs, { recursive: true });
  if (!fs.existsSync(p.progress)) fs.writeFileSync(p.progress, PROGRESS_HEADER);
  if (!fs.existsSync(p.decisions)) fs.writeFileSync(p.decisions, DECISIONS_HEADER);
  if (!fs.existsSync(p.gitignore)) fs.writeFileSync(p.gitignore, 'state.json\nstate.json.*\nlogs/\n*.tmp\n');
  return p;
}

export function loadState(root) {
  const st = readJson(buildPaths(root).state, null);
  return st && typeof st === 'object' && st.version === STATE_VERSION ? st : null;
}

export function saveState(root, st) {
  st.updatedAt = new Date().toISOString();
  writeJson(buildPaths(root).state, st);
  return st;
}

export function newState({ id, request, engine, branch, baseBranch, createdRepo }) {
  return {
    version: STATE_VERSION,
    id,
    request,
    createdAt: new Date().toISOString(),
    updatedAt: null,
    phase: 'spec',
    engine,
    branch,
    baseBranch,
    createdRepo: !!createdRepo,
    blueprint: null,
    current: null,
    totals: { usd: 0, sessions: 0, ms: 0 },
    sessions: [],
    reviewed: {},
    audits: {},
    milestoneStart: {},
    installHash: null,
    stopped: null,
    app: null,
    outcome: null,
    extensions: []
  };
}

export function loadFeatures(root) {
  const v = readJson(buildPaths(root).features, null);
  return v && Array.isArray(v.features) ? v.features : null;
}

export function saveFeatures(root, features) {
  writeJson(buildPaths(root).features, { note: 'Only the lightsout harness changes status, tries and reason.', features });
}

export function loadApp(root) {
  return readJson(buildPaths(root).app, null);
}

function stamp() {
  return new Date().toISOString().replace('T', ' ').slice(0, 16);
}

export function appendProgress(root, text) {
  const p = buildPaths(root);
  fs.mkdirSync(p.dir, { recursive: true });
  fs.appendFileSync(p.progress, `\n${String(text).trim()}\n`);
}

/** The harness's own one-line entries in the progress log. */
export function harnessNote(root, text) {
  appendProgress(root, `- ${stamp()} harness: ${text}`);
}

export function appendDecision(root, text) {
  const p = buildPaths(root);
  fs.mkdirSync(p.dir, { recursive: true });
  fs.appendFileSync(p.decisions, `- ${stamp()} ${String(text).trim()}\n`);
}

export function tailLines(text, n) {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
  return lines.slice(-n).join('\n');
}

const ID_RE = /^[A-Za-z][\w-]{0,31}$/;

/**
 * Turn whatever the spec session produced into a clean feature list. Every feature starts
 * pending with zero tries, whatever the input says: status is the harness's to set.
 * Returns { features, errors }.
 */
export function normalizeFeatures(raw, { startIndex = 1, existingIds = [] } = {}) {
  const errors = [];
  const list = Array.isArray(raw) ? raw : raw && Array.isArray(raw.features) ? raw.features : null;
  if (!list) return { features: [], errors: ['features must be a list'] };
  if (!list.length) errors.push('the feature list is empty');
  const seen = new Set(existingIds);
  const out = [];
  let n = startIndex;
  list.forEach((f, i) => {
    if (!f || typeof f !== 'object') {
      errors.push(`feature ${i + 1} is not an object`);
      return;
    }
    let id = typeof f.id === 'string' && ID_RE.test(f.id.trim()) ? f.id.trim() : null;
    if (!id || seen.has(id)) {
      while (seen.has(`F${String(n).padStart(3, '0')}`)) n++;
      id = `F${String(n).padStart(3, '0')}`;
    }
    n++;
    seen.add(id);
    const title = String(f.title || f.name || '').trim();
    if (!title) errors.push(`feature ${id} has no title`);
    const steps = (Array.isArray(f.acceptance) ? f.acceptance : Array.isArray(f.steps) ? f.steps : []).map((s) => String(s).trim()).filter(Boolean);
    if (!steps.length) errors.push(`feature ${id} has no acceptance steps`);
    const milestone = Number.isInteger(Number(f.milestone)) && Number(f.milestone) > 0 ? Number(f.milestone) : 1;
    out.push({
      id,
      title,
      description: String(f.description || '').trim(),
      milestone,
      milestoneName: f.milestoneName || f.milestone_name ? String(f.milestoneName || f.milestone_name) : undefined,
      acceptance: steps,
      dependsOn: (Array.isArray(f.dependsOn) ? f.dependsOn : Array.isArray(f.depends_on) ? f.depends_on : []).map(String),
      status: 'pending',
      tries: 0,
      reason: null
    });
  });
  if (out.length > 300) errors.push(`${out.length} features is too many for one build; keep it at 300 or fewer`);
  const ids = new Set([...existingIds, ...out.map((f) => f.id)]);
  for (const f of out) f.dependsOn = f.dependsOn.filter((d) => ids.has(d) && d !== f.id);
  return { features: out, errors };
}

/** Clean app.json. start may be null for an app with no server (a CLI or a library). */
export function normalizeApp(raw) {
  const errors = [];
  const a = raw && typeof raw === 'object' ? raw : {};
  const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const port = Number(a.port);
  const app = {
    stack: str(a.stack),
    install: str(a.install),
    start: str(a.start),
    port: Number.isInteger(port) && port > 0 && port < 65536 ? port : 3000,
    health: str(a.health) || (str(a.start) ? '/' : null),
    e2e: a.e2e === 'playwright' ? 'playwright' : 'fetch',
    checks: (Array.isArray(a.checks) ? a.checks : []).filter((c) => c && str(c.cmd)).map((c, i) => ({ name: str(c.name) || `check-${i + 1}`, cmd: c.cmd.trim() })),
    env: a.env && typeof a.env === 'object' && !Array.isArray(a.env) ? Object.fromEntries(Object.entries(a.env).filter(([k, v]) => /^[A-Z_][A-Z0-9_]*$/.test(k) && typeof v === 'string')) : {}
  };
  if (raw && raw.start !== undefined && raw.start !== null && !app.start) errors.push('app.start must be a command, or null when the app has no server');
  return { app, errors };
}

/** Features in build order: by milestone, then the order the spec listed them. */
export function buildOrder(features) {
  return features.map((f, i) => ({ f, i })).sort((a, b) => a.f.milestone - b.f.milestone || a.i - b.i).map((x) => x.f);
}

export function counts(features) {
  const c = { total: features.length, passed: 0, blocked: 0, pending: 0, failed: 0, building: 0 };
  for (const f of features) c[f.status] = (c[f.status] || 0) + 1;
  return c;
}

export function milestones(features) {
  return [...new Set(features.map((f) => f.milestone))].sort((a, b) => a - b);
}

/** Ensure spec.md carries a "Done when" section (the done contract). */
export function withDoneWhen(specText, doneWhen, features) {
  const text = String(specText || '').trim();
  if (/^#+\s*Done when\b/im.test(text)) return `${text}\n`;
  const items = (Array.isArray(doneWhen) && doneWhen.length ? doneWhen : features.map((f) => `${f.id} ${f.title}: its acceptance check passes against the running app`)).map((d) => `- ${d}`);
  return `${text || '# Spec'}\n\n## Done when\n\n${items.join('\n')}\n- Every project check in app.json passes.\n- The app starts with the start command in app.json and answers its health check.\n`;
}
