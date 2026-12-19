// `lightsout-harness restore`: undo init (put changed files back, remove added ones),
// or undo a run (go back to the branch you started from; the run's branch is kept for reference).
import path from 'node:path';
import { CONFIG_DIR, readJson } from '../harness/hooks/lib/common.mjs';
import { repoRoot, git, currentBranch, dirtyFiles } from '../harness/hooks/lib/git.mjs';
import { listBackups, restoreBackup } from './lib/backup.mjs';

export function restore({ cwd = process.cwd(), id, list = false, runId, deleteBranch = false, log = console.log } = {}) {
  const root = repoRoot(cwd);
  if (!root) throw new Error('This folder is not inside a git repository.');

  if (runId) {
    const s = readJson(path.join(root, CONFIG_DIR, 'runs', runId, 'summary.json'), null);
    if (!s) throw new Error(`No run named ${runId}. Runs are listed in .lightsout/runs/.`);
    const dirty = dirtyFiles(root).filter((f) => !f.startsWith('.lightsout/'));
    if (dirty.length) throw new Error(`You have uncommitted changes (${dirty.slice(0, 5).join(', ')}). Commit or stash them first.`);
    if (!s.base || !s.base.branch) throw new Error('This run did not record its starting branch.');
    if (currentBranch(root) !== s.base.branch && git(root, ['checkout', s.base.branch]) === null) throw new Error(`Could not switch back to ${s.base.branch}.`);
    log(`Back on ${s.base.branch}. Your code is as it was before run ${runId}.`);
    if (s.branch && s.branch !== s.base.branch) {
      if (deleteBranch) {
        git(root, ['branch', '-D', s.branch]);
        log(`Deleted local branch ${s.branch}.`);
      } else log(`The run's work is still on branch ${s.branch}. Delete it with: git branch -D ${s.branch}`);
    }
    log('If the run already opened or merged a pull request, close or revert it on your code host.');
    return { kind: 'run', branch: s.base.branch };
  }

  const backups = listBackups(root);
  if (list || !backups.length) {
    if (!backups.length) log('No init backups yet. Nothing to restore.');
    for (const b of backups) log(`${b.id}  ${b.kind || 'init'} ${b.version || ''}  ${b.created.length} added, ${b.modified.length} changed`);
    return { kind: 'list', backups };
  }
  const target = id || backups[backups.length - 1].id;
  const r = restoreBackup(root, target);
  log(`Restored backup ${target}: ${r.restored.length} file(s) put back, ${r.removed.length} added file(s) removed.`);
  if (r.kept.length) log(`Kept a copy of ${r.kept.length} file(s) that changed after setup (like lessons) in ${path.relative(root, r.keptDir)}.`);
  return { kind: 'init', id: target, ...r };
}
