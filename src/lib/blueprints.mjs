// App blueprints: skill packs Claude reads before it builds (harness/blueprints/<name>/),
// plus the ops template each one ships so Claude can also run the app over MCP.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { toPosix } from '../../harness/hooks/lib/common.mjs';
import { lh } from './launcher.mjs';

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const BLUEPRINTS_DIR = path.join(PKG, 'harness', 'blueprints');
export const TEMPLATES_DIR = path.join(PKG, 'harness', 'templates');
/** Where init puts blueprints in a repo (inside the protected .claude/lightsout/ folder). */
export const REPO_BLUEPRINTS = '.claude/lightsout/blueprints';
/** The harness's own copy of the MCP smoke check, so a run can't weaken it. */
export const REPO_SMOKE = '.claude/lightsout/mcp-smoke.mjs';
export const SMOKE_SOURCE = path.join(TEMPLATES_DIR, 'mcp-ops', 'smoke.mjs');
export const OPS_SERVER_NAME = 'lightsout-ops';
export const SMOKE_CHECK_NAME = 'mcp-smoke';

export function listFiles(dir, base = dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...listFiles(abs, base));
    else out.push(toPosix(path.relative(base, abs)));
  }
  return out.sort();
}

/** Read `name:` and `description:` from a SKILL.md frontmatter block. */
export function parseFrontmatter(text) {
  const m = String(text).match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/);
  if (!m) return null;
  const out = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([\w-]+):\s*(.*)$/);
    if (kv) out[kv[1]] = kv[2].trim();
  }
  return out;
}

function load(name) {
  const dir = path.join(BLUEPRINTS_DIR, name);
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'blueprint.json'), 'utf8'));
  const skillFile = path.join(dir, manifest.skill || 'SKILL.md');
  const fm = parseFrontmatter(fs.readFileSync(skillFile, 'utf8')) || {};
  const files = listFiles(dir);
  const bytes = files.reduce((n, f) => n + fs.statSync(path.join(dir, f)).size, 0);
  return {
    name,
    title: manifest.title || name,
    description: fm.description || '',
    skillName: fm.name,
    dir,
    skillFile,
    files,
    bytes,
    config: manifest.config || null,
    modules: Array.isArray(manifest.modules) ? manifest.modules : [],
    keywords: Array.isArray(manifest.keywords) ? manifest.keywords : [],
    ops: manifest.ops || null
  };
}

export function listBlueprints() {
  let names = [];
  try {
    names = fs.readdirSync(BLUEPRINTS_DIR, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return [];
  }
  return names.filter((n) => fs.existsSync(path.join(BLUEPRINTS_DIR, n, 'blueprint.json'))).sort().map(load);
}

export function getBlueprint(name) {
  const all = listBlueprints();
  const bp = all.find((b) => b.name === String(name || '').toLowerCase());
  if (!bp) throw Object.assign(new Error(`No blueprint named "${name}". Blueprints: ${all.map((b) => b.name).join(', ') || 'none'}. See them with: ${lh()} blueprint list`), { exit: 3 });
  return bp;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Pick the blueprint a plain-words request fits, from each blueprint's keywords, or null when none
 * fits clearly (no keyword, or a tie). Pure, so `build` can call it before anything is written.
 * Returns { name, score, matched } for the best one.
 */
export function pickBlueprint(request, all = listBlueprints()) {
  const text = ` ${String(request || '').toLowerCase().replace(/\s+/g, ' ')} `;
  const scored = all
    .map((b) => {
      const matched = b.keywords.filter((k) => new RegExp(`(^|[^a-z0-9])${escapeRe(k.toLowerCase())}s?([^a-z0-9]|$)`).test(text));
      return { name: b.name, score: matched.length, matched };
    })
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  if (!scored.length || scored[0].score === 0) return null;
  if (scored[1] && scored[1].score === scored[0].score) return null;
  return scored[0];
}

/** The SKILL.md path inside a repo, as the prompts name it. */
export function repoSkillPath(bp) {
  return `${REPO_BLUEPRINTS}/${bp.name}/${toPosix(path.relative(bp.dir, bp.skillFile))}`;
}

/** The check a run adds for a blueprint with an ops server: start it and list its tools. */
export function smokeCheck(bp) {
  const tools = bp.ops.tools && bp.ops.tools.length ? ` --expect ${bp.ops.tools.join(',')}` : '';
  return { name: SMOKE_CHECK_NAME, cmd: `node ${REPO_SMOKE} ${bp.ops.dir}/server.mjs${tools}`, required: true };
}

/** Template files as [relative path in the repo, bytes]. */
export function opsTemplateFiles(bp) {
  const src = path.join(TEMPLATES_DIR, bp.ops.template);
  return listFiles(src).map((rel) => [`${bp.ops.dir}/${rel}`, fs.readFileSync(path.join(src, rel))]);
}

/** The .mcp.json entry for the ops server. Values come from the person's environment, never the file. */
export function opsServerEntry(dir) {
  return {
    type: 'stdio',
    command: 'node',
    args: [`${dir}/server.mjs`],
    env: { OPS_ADAPTER: '${OPS_ADAPTER:-http}', OPS_API_URL: '${OPS_API_URL:-http://localhost:3000/api}', OPS_API_TOKEN: '${OPS_API_TOKEN:-}' }
  };
}

/** Add our server to an .mcp.json object. Existing entries, ours included, are never replaced. */
export function mergeMcpJson(existing, dir) {
  const out = structuredClone(existing && typeof existing === 'object' && !Array.isArray(existing) ? existing : {});
  out.mcpServers = out.mcpServers && typeof out.mcpServers === 'object' && !Array.isArray(out.mcpServers) ? out.mcpServers : {};
  if (!out.mcpServers[OPS_SERVER_NAME]) out.mcpServers[OPS_SERVER_NAME] = opsServerEntry(dir);
  return out;
}

/**
 * The .mcp.json text to write for a repo, or null to leave it alone: there is no ops server yet,
 * or the existing file is not valid JSON (then `invalid` is true).
 */
export function mcpJsonFor(root) {
  const dirs = [...new Set(listBlueprints().filter((b) => b.ops).map((b) => b.ops.dir))].filter((d) => fs.existsSync(path.join(root, d, 'server.mjs')));
  if (!dirs.length) return { text: null };
  const file = path.join(root, '.mcp.json');
  let current = {};
  if (fs.existsSync(file)) {
    try {
      current = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      return { text: null, invalid: true };
    }
  }
  if (current && current.mcpServers && current.mcpServers[OPS_SERVER_NAME]) return { text: null, already: true, dir: dirs[0] };
  return { text: JSON.stringify(mergeMcpJson(current, dirs[0]), null, 2) + '\n', dir: dirs[0] };
}
