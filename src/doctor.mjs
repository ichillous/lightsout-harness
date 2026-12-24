// `lightsout-harness doctor`: checks everything the harness needs and says what to fix.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { configPath, loadConfig, readJson } from '../harness/hooks/lib/common.mjs';
import { repoRoot, originUrl } from '../harness/hooks/lib/git.mjs';
import { loadGraph } from '../harness/hooks/lib/graph.mjs';
import { loadLessons } from '../harness/hooks/lib/lessons.mjs';
import { detectHost } from './lib/detect.mjs';
import { resolveClaude, claudeAvailable, claudeFeatures } from './run.mjs';
import { HOOK_MARKER } from './lib/merge.mjs';
import { detectPresent, detectNeo4jDesktop, osKind } from './setup.mjs';
import { readNeo4jSettings, createClient } from '../harness/hooks/lib/neo4j.mjs';
import { dockerState } from './lib/neo4j-setup.mjs';
import { runningDashboard } from './dashboard.mjs';
import { sdkInstalled, SDK_PACKAGE } from './lib/sdk-engine.mjs';

export async function doctor({ cwd = process.cwd(), claudeBin, log = console.log, fetchImpl } = {}) {
  const rows = [];
  const add = (ok, what, fix = '', optional = false) => rows.push({ ok, what, fix, optional });

  const [major, minor] = process.versions.node.split('.').map(Number);
  add(major > 18 || (major === 18 && minor >= 17), `Node ${process.versions.node}`, 'Install Node 18.17 or newer, or run the one-line installer in the README.');

  const g = spawnSync('git', ['--version'], { encoding: 'utf8', windowsHide: true });
  add(g.status === 0, g.status === 0 ? g.stdout.trim() : 'git', 'Run: npx lightsout-harness setup');

  const bin = resolveClaude({ claudeBin });
  const v = claudeAvailable(bin);
  add(!!v, v ? `Claude Code ${v}` : 'Claude Code', 'Run: npx lightsout-harness setup   (installs Claude Code and signs you in)');
  if (v) {
    const f = claudeFeatures(bin);
    add(f.maxBudget, 'money cap flag (--max-budget-usd)', 'Update Claude Code; without it the money cap is only checked between rounds.');
    add(f.permissionPrompts, 'no-prompt flag (--permission-prompts)', 'Update Claude Code; without it a permission prompt could wait for a person.');
  }

  add(sdkInstalled(repoRoot(cwd)), `Claude Agent SDK (optional; run uses it when installed)`, `Run: npm install ${SDK_PACKAGE}   (without it, run uses the claude CLI)`, true);

  const extras = detectPresent({ os: osKind() });
  add(extras.graphify, 'Graphify (optional extra)', 'Run: npx lightsout-harness setup --full', true);
  const docker = dockerState();
  const neoAvailable = extras.neo4j || docker === 'running';
  add(neoAvailable, neoAvailable ? `Neo4j can run here (${docker === 'running' ? 'Docker' : 'installed server'})` : 'Neo4j (for the code graph on big repos)', docker === 'installed' ? 'Start Docker, then run: npx lightsout-harness graph up' : `Run: npx lightsout-harness setup${detectNeo4jDesktop({ os: osKind() }) ? '   (Neo4j Desktop is installed, but the harness needs Docker or the Neo4j server)' : ''}`, true);

  const root = repoRoot(cwd);
  add(!!root, root ? `git repo at ${root}` : 'git repo', 'cd into your repository.');
  if (root) {
    const host = detectHost(originUrl(root));
    add(true, `code host: ${host}`);
    const hasCfg = fs.existsSync(configPath(root));
    add(hasCfg, '.lightsout/config.json', 'Run: npx lightsout-harness init');
    if (hasCfg) {
      const cfg = loadConfig(root);
      add(cfg.checks.length > 0, `checks: ${cfg.checks.map((c) => c.cmd).join(' | ') || 'none'}`, 'Add your test command to "checks" in .lightsout/config.json, or let the first run propose them.');
      add(true, `caps: ${cfg.caps.minutes} min, $${cfg.caps.usd}, ${cfg.caps.rounds} rounds · ship: ${cfg.ship}`);
      if (cfg.host.startsWith('bitbucket')) add(!!process.env.BITBUCKET_TOKEN, 'BITBUCKET_TOKEN is set (value not shown)', 'Set BITBUCKET_TOKEN so the factory can open pull requests on Bitbucket.');
      if (cfg.host === 'github') {
        const gh = spawnSync('gh', ['auth', 'status'], { encoding: 'utf8', windowsHide: true, shell: process.platform === 'win32' });
        add(gh.status === 0 || !!process.env.GH_TOKEN || !!process.env.GITHUB_TOKEN, 'GitHub sign-in (gh or GH_TOKEN)', 'Run "gh auth login" or set GH_TOKEN so the factory can open pull requests.');
      }
    }
    const settings = readJson(path.join(root, '.claude', 'settings.json'), {});
    const hooked = JSON.stringify(settings.hooks || {}).includes(HOOK_MARKER);
    add(hooked, 'hooks in .claude/settings.json', 'Run: npx lightsout-harness init');
    const graph = loadGraph(root);
    add(!!graph, graph ? `code graph: ${Object.keys(graph.files).length} files${graph.partial ? ' (partial, still indexing)' : ''}` : 'code graph', 'It builds on the next session start, or run: npx lightsout-harness graph');
    const neo = readNeo4jSettings(root);
    if (!neo) add(false, 'Neo4j for this repo: not set up (the harness uses graph.json)', 'Run: npx lightsout-harness graph up', true);
    else {
      let up = false;
      try {
        up = await createClient({ url: neo.url, user: neo.user, password: neo.password, database: neo.database, timeoutMs: 3000, fetchImpl }).ping();
      } catch {
        up = false;
      }
      add(up, up ? `Neo4j for this repo: up at ${neo.url} (${neo.method}; password in .lightsout/secrets, not shown)` : `Neo4j for this repo: not answering at ${neo.url}`, 'Run: npx lightsout-harness graph up', true);
    }
    const dash = runningDashboard(root);
    add(!!dash, dash ? `dashboard: ${dash.url}` : 'dashboard: not running', 'Run: npx lightsout-harness dashboard', true);
    add(true, `lessons: ${loadLessons(root).length}`);
  }

  for (const r of rows) log(`${r.ok ? 'ok  ' : r.optional ? '--  ' : 'FIX '} ${r.what}${r.ok || !r.fix ? '' : `\n      -> ${r.fix}`}`);
  const bad = rows.filter((r) => !r.ok && !r.optional).length;
  log(bad ? `\n${bad} thing(s) to fix.` : '\nAll good.');
  return { ok: bad === 0, rows };
}
