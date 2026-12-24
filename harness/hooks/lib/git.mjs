import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export function git(root, args, opts = {}) {
  const r = spawnSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    timeout: opts.timeout ?? 15000,
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true
  });
  if (r.error || r.status !== 0) {
    if (opts.throw) throw new Error(`git ${args.join(' ')} failed: ${(r.stderr || r.error || '').toString().trim()}`);
    return null;
  }
  return r.stdout.replace(/\r\n/g, '\n');
}

export function headSha(root) {
  const out = git(root, ['rev-parse', 'HEAD']);
  return out ? out.trim() : null;
}

export function isRepo(root) {
  return git(root, ['rev-parse', '--is-inside-work-tree']) !== null;
}

export function repoRoot(dir) {
  const out = git(dir, ['rev-parse', '--show-toplevel']);
  return out ? out.trim() : null;
}

export function currentBranch(root) {
  const out = git(root, ['rev-parse', '--abbrev-ref', 'HEAD']);
  return out ? out.trim() : null;
}

/** Lines of `git status --porcelain`, ignoring lightsout's own working files. */
export function dirtyFiles(root) {
  const out = git(root, ['status', '--porcelain', '--untracked-files=all']);
  if (out === null) return [];
  return out
    .split('\n')
    .filter(Boolean)
    .map((l) => l.slice(3).replace(/^"|"$/g, ''))
    .filter((f) => !f.startsWith('.lightsout/state/') && !f.startsWith('.lightsout/runs/') && !f.startsWith('.lightsout/backups/') && !f.startsWith('.lightsout/secrets/') && f !== '.lightsout/graph.json');
}

export function originUrl(root) {
  const out = git(root, ['remote', 'get-url', 'origin']);
  return out ? out.trim() : '';
}

export function recentCommits(root, files = [], n = 3) {
  const args = ['log', `-n${n}`, '--date=short', '--format=%h %ad %s'];
  if (files.length) args.push('--', ...files);
  const out = git(root, args);
  return out ? out.split('\n').filter(Boolean) : [];
}

export function lsFiles(root) {
  const out = git(root, ['ls-files', '--cached', '--others', '--exclude-standard']);
  return out === null ? null : out.split('\n').filter(Boolean);
}

/** HEAD plus the changed files (not counting lightsout's own folder): "has anything changed?" */
export function workFingerprint(root) {
  const h = crypto.createHash('sha256');
  h.update(String(headSha(root)));
  h.update(git(root, ['diff', 'HEAD', '--', '.', ':(exclude).lightsout']) || '');
  for (const f of dirtyFiles(root).filter((x) => !x.startsWith('.lightsout/'))) {
    h.update(f);
    try {
      const st = fs.statSync(path.join(root, f));
      h.update(`${st.size}:${st.mtimeMs}`);
    } catch {
      h.update('gone');
    }
  }
  return h.digest('hex');
}
