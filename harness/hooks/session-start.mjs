#!/usr/bin/env node
// SessionStart: keep the code graph fresh and hand Claude a short "where we are" note.
import path from 'node:path';
import { runHook, loadConfig, stateDir, writeJson } from './lib/common.mjs';
import { ensureGraph } from './lib/graph.mjs';
import { headSha, currentBranch, recentCommits, isRepo, workFingerprint } from './lib/git.mjs';
import { loadLessons } from './lib/lessons.mjs';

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
  const lines = [
    '[lightsout 4D] Session context',
    `branch: ${currentBranch(root) || 'unknown'} · graph: ${Object.keys(graph.files).length} files${graph.partial ? ' (partial)' : ''}${rebuilt ? ', rebuilt' : ''} · lessons: ${lessons.length}`,
    ...recentCommits(root, [], 3).map((c) => `recent: ${c}`),
    'Before you finish, the done gate runs the project checks. Fix failures; never skip or delete tests.'
  ];
  process.stdout.write(lines.join('\n') + '\n');
});

function safe(id) {
  return String(id).replace(/[^\w-]/g, '_').slice(0, 80);
}
