// `lightsout-harness init`: adds the 4D setup to a repo. Safe to run again: it updates in place.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_CONFIG, configPath, readJson, toPosix } from '../harness/hooks/lib/common.mjs';
import { repoRoot } from '../harness/hooks/lib/git.mjs';
import { buildGraph, graphPath } from '../harness/hooks/lib/graph.mjs';
import { LESSONS_HEADER } from '../harness/hooks/lib/lessons.mjs';
import { detectAll } from './lib/detect.mjs';
import { ChangeSet } from './lib/backup.mjs';
import { mergeSettings, mergeClaudeMd, mergeGitignore } from './lib/merge.mjs';
import { BLUEPRINTS_DIR, REPO_BLUEPRINTS, REPO_SMOKE, SMOKE_SOURCE, mcpJsonFor } from './lib/blueprints.mjs';

export const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const VERSION = readJson(path.join(PKG_ROOT, 'package.json'), {}).version || '0.0.0';

function listFiles(dir, base = dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...listFiles(abs, base));
    else out.push(toPosix(path.relative(base, abs)));
  }
  return out.sort();
}

/** The config file init writes: detected values over defaults, the person's own values over both. */
export function buildConfig(existing, detected) {
  const base = {
    version: DEFAULT_CONFIG.version,
    host: detected.host,
    baseBranch: detected.baseBranch,
    checks: detected.checks,
    caps: DEFAULT_CONFIG.caps,
    models: DEFAULT_CONFIG.models,
    ship: DEFAULT_CONFIG.ship,
    permissionMode: DEFAULT_CONFIG.permissionMode,
    context: DEFAULT_CONFIG.context,
    doneGate: DEFAULT_CONFIG.doneGate
  };
  if (!existing) return base;
  const out = { ...base, ...existing };
  // An empty checks list in an old config gets the newly detected checks.
  if (!Array.isArray(existing.checks) || !existing.checks.length) out.checks = detected.checks;
  return out;
}

export function init({ cwd = process.cwd(), dryRun = false, fable = true, log = console.log } = {}) {
  const root = repoRoot(cwd);
  if (!root) throw new Error('This folder is not inside a git repository. Run "git init" first, or cd into your repo.');

  const settingsFile = path.join(root, '.claude', 'settings.json');
  let settings = {};
  if (fs.existsSync(settingsFile)) {
    try {
      settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    } catch {
      throw new Error('.claude/settings.json is not valid JSON, so init left it alone. Fix it, then run init again.');
    }
  }

  const detected = detectAll(root);
  const existingConfig = readJson(configPath(root), null);
  const config = buildConfig(existingConfig, detected);
  if (!fable) config.models = { ...config.models, oracle: config.models.oracleFallback || 'opus' };

  const cs = new ChangeSet(root, { dryRun });
  const H = path.join(PKG_ROOT, 'harness');

  // Hooks (Node scripts, cross-platform).
  for (const rel of listFiles(path.join(H, 'hooks'))) cs.write(`.claude/lightsout/hooks/${rel}`, fs.readFileSync(path.join(H, 'hooks', rel)));
  cs.write('.claude/lightsout/installed.json', JSON.stringify({ name: 'lightsout-harness', version: VERSION }, null, 2) + '\n');

  // Subagents.
  for (const rel of listFiles(path.join(H, 'agents'))) {
    let text = fs.readFileSync(path.join(H, 'agents', rel), 'utf8');
    if (rel === 'lightsout-oracle.md' && config.models.oracle !== 'fable') text = text.replace(/^model: fable$/m, `model: ${config.models.oracle}`);
    cs.write(`.claude/agents/${rel}`, text);
  }

  // Skills.
  for (const rel of listFiles(path.join(H, 'skills'))) cs.write(`.claude/skills/${rel}`, fs.readFileSync(path.join(H, 'skills', rel)));

  // Saved queries for Neo4j Browser (the same views as the dashboard).
  for (const rel of listFiles(path.join(H, 'neo4j'))) cs.write(`.claude/lightsout/neo4j/${rel}`, fs.readFileSync(path.join(H, 'neo4j', rel)));

  // Blueprints (app skill packs) and the harness's own MCP smoke check, both in the protected folder.
  if (fs.existsSync(BLUEPRINTS_DIR)) for (const rel of listFiles(BLUEPRINTS_DIR)) cs.write(`${REPO_BLUEPRINTS}/${rel}`, fs.readFileSync(path.join(BLUEPRINTS_DIR, rel)));
  cs.write(REPO_SMOKE, fs.readFileSync(SMOKE_SOURCE));

  // The app's MCP ops server, registered only when the repo already has one. Merged, never clobbered.
  const mcp = mcpJsonFor(root);
  if (mcp.text) cs.write('.mcp.json', mcp.text);

  // Settings, CLAUDE.md, .gitignore: merged, never replaced.
  cs.write('.claude/settings.json', JSON.stringify(mergeSettings(settings), null, 2) + '\n');
  const claudeMdPath = path.join(root, 'CLAUDE.md');
  const block = fs.readFileSync(path.join(H, 'templates', 'claude-md-block.md'), 'utf8');
  cs.write('CLAUDE.md', mergeClaudeMd(fs.existsSync(claudeMdPath) ? fs.readFileSync(claudeMdPath, 'utf8') : '', block));
  const giPath = path.join(root, '.gitignore');
  cs.write('.gitignore', mergeGitignore(fs.existsSync(giPath) ? fs.readFileSync(giPath, 'utf8') : ''));

  // Factory config and memory.
  cs.write('.lightsout/config.json', JSON.stringify(config, null, 2) + '\n');
  if (!fs.existsSync(path.join(root, '.lightsout', 'lessons.md'))) cs.write('.lightsout/lessons.md', LESSONS_HEADER);
  if (!fs.existsSync(path.join(root, '.lightsout', 'lessons', 'inbox'))) cs.write('.lightsout/lessons/inbox/.gitkeep', '');

  const manifest = cs.save({ kind: 'init', version: VERSION });

  let graphFiles = 0;
  if (!dryRun) {
    const graph = buildGraph(root, config);
    fs.mkdirSync(path.dirname(graphPath(root)), { recursive: true });
    fs.writeFileSync(graphPath(root), JSON.stringify(graph) + '\n');
    graphFiles = Object.keys(graph.files).length;
  }

  const mcpStatus = mcp.invalid ? 'invalid' : mcp.text || mcp.already ? 'registered' : 'none';
  const summary = { neo4j: fs.existsSync(path.join(root, '.lightsout', 'secrets', 'neo4j.json')), root, dryRun, host: config.host, baseBranch: config.baseBranch, checks: config.checks, created: cs.created, modified: cs.modified, backupId: manifest ? manifest.id : null, graphFiles, mcp: mcpStatus };
  printSummary(summary, log);
  return summary;
}

function printSummary(s, log) {
  log(s.dryRun ? 'lightsout-harness init (dry run, nothing written)' : 'lightsout-harness init: done');
  log(`  repo:        ${s.root}`);
  log(`  code host:   ${s.host}   base branch: ${s.baseBranch}`);
  log(`  checks:      ${s.checks.length ? s.checks.map((c) => c.cmd).join('  |  ') : 'none found (the first run will propose them)'}`);
  log(`  files:       ${s.created.length} added, ${s.modified.length} changed`);
  if (s.modified.length) log(`  changed:     ${s.modified.join(', ')}`);
  if (s.backupId) log(`  backup:      .lightsout/backups/${s.backupId}  (undo with: npx lightsout-harness restore ${s.backupId})`);
  if (!s.dryRun) log(`  code graph:  ${s.graphFiles} files indexed${s.neo4j ? ', Neo4j is set up for this repo' : ' (for Neo4j and the live dashboard: npx lightsout-harness graph up)'}`);
  if (s.mcp === 'registered') log('  ops server:  lightsout-ops is in .mcp.json, so Claude Code can run the app over MCP');
  if (s.mcp === 'invalid') log('  ops server:  .mcp.json is not valid JSON, so init left it alone. Fix it, then run init again.');
  log('');
  log('Next: open Claude Code in this repo and work as usual, or run the factory:');
  log('  npx lightsout-harness run "describe what to build"');
}
