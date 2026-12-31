#!/usr/bin/env node
// SessionStart: keep the code graph fresh and hand Claude a short "where we are" note.
// graph.json is updated within a time budget (big repos finish over the next sessions or in the
// background worker). When Neo4j is set up, the worker also syncs it, and hot spots come from it.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runHook, loadConfig, stateDir, writeJson, readJson, recordPluginRoot, DEFAULT_CONFIG } from './lib/common.mjs';
import { ensureGraph, hotSpots } from './lib/graph.mjs';
import { headSha, currentBranch, recentCommits, isRepo, workFingerprint } from './lib/git.mjs';
import { loadLessons } from './lib/lessons.mjs';
import { neo4jFor, withBudget, readNeo4jSettings } from './lib/neo4j.mjs';
import { spawnWorker, pidAlive } from './lib/sync-queue.mjs';

const WORKER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'graph-worker.mjs');

await runHook('session-start', async (input, root) => {
  if (!isRepo(root)) return;
  const cfg = loadConfig(root);
  if (input.session_id) {
    writeJson(path.join(stateDir(root), 'sessions', `${safe(input.session_id)}.json`), {
      startHead: headSha(root),
      startFingerprint: workFingerprint(root),
      startedAt: new Date().toISOString(),
      strikes: 0,
      lessonAsked: false
    });
  }
  const { graph, rebuilt } = ensureGraph(root, cfg);
  const lessons = loadLessons(root).filter((l) => l.status === 'verified');
  const hasNeo = !!readNeo4jSettings(root);
  if (hasNeo || graph.partial) spawnWorker(root, WORKER, { all: true });

  let hot = null;
  const client = neo4jFor(root, cfg);
  if (client) {
    const budget = ((cfg.graph && cfg.graph.neo4j) || DEFAULT_CONFIG.graph.neo4j).contextBudgetMs;
    hot = await withBudget(budget, async () => (await client.run('MATCH (f:File) WHERE f.churn > 0 RETURN f.path AS file ORDER BY f.churn DESC, f.fanIn DESC LIMIT 3')).rows.map((r) => r.file), null);
  }
  if (!hot) hot = hotSpots(graph, 3).byChurn.map((h) => h.file);
  const dash = readJson(path.join(stateDir(root), 'dashboard.json'), null);

  const lines = [
    '[lightsout 4D] Session context',
    `branch: ${currentBranch(root) || 'unknown'} · graph: ${Object.keys(graph.files).length} files${graph.partial ? ' (partial, still indexing)' : ''}${rebuilt ? ', updated' : ''} · ${hasNeo ? 'Neo4j: on' : 'Neo4j: off (graph.json)'} · lessons: ${lessons.length}`,
    ...recentCommits(root, [], 3).map((c) => `recent: ${c}`),
    ...(hot.length ? [`hot spots (change often, test well): ${hot.join(', ')}`] : []),
    ...(dash && dash.url && pidAlive(dash.pid) ? [`dashboard: ${dash.url}`] : []),
    'Before you finish, the done gate runs the project checks. Fix failures; never skip or delete tests.',
    ...buildLines(root)
  ];
  process.stdout.write(lines.join('\n') + '\n');
}, { first: (input, root) => isRepo(root) && recordPluginRoot(root) });

/** During `lightsout-harness build`: the role, the feature and the end of the handoff log. */
function buildLines(root) {
  if (process.env.LIGHTSOUT_BUILD !== '1') return [];
  const role = process.env.LIGHTSOUT_BUILD_ROLE || 'builder';
  const feature = process.env.LIGHTSOUT_BUILD_FEATURE;
  const out = [`[lightsout build] you are the ${role}${feature ? ` for ${feature}` : ''}. The memory is in .lightsout/build/ (spec.md, features.json, progress.md, decisions.md, app.json).`];
  if (role === 'builder') {
    try {
      const text = fs.readFileSync(path.join(root, '.lightsout', 'build', 'progress.md'), 'utf8').replace(/\r\n/g, '\n').trim().split('\n');
      out.push('Last lines of .lightsout/build/progress.md:', ...text.slice(-25));
    } catch {
      // no log yet
    }
  }
  return out;
}

function safe(id) {
  return String(id).replace(/[^\w-]/g, '_').slice(0, 80);
}
