// Every file init changes is backed up first. `restore` puts everything back.
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { CONFIG_DIR, readJson, writeJson } from '../../harness/hooks/lib/common.mjs';
import { lh } from './launcher.mjs';

export function backupsDir(root) {
  return path.join(root, CONFIG_DIR, 'backups');
}

export function stamp(d = new Date()) {
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
}

/**
 * A change set: records created and modified files and keeps the original bytes.
 * Call write() for every file; call save() at the end.
 */
export class ChangeSet {
  constructor(root, { dryRun = false, id = stamp() } = {}) {
    this.root = root;
    this.dryRun = dryRun;
    this.id = id;
    this.dir = path.join(backupsDir(root), id);
    this.created = [];
    this.modified = [];
    this.unchanged = [];
    this.hashes = {};
  }

  /** Write `content` to `rel` (posix path from the repo root), backing up any existing file. */
  write(rel, content) {
    const abs = path.join(this.root, rel);
    const next = Buffer.isBuffer(content) ? content : Buffer.from(String(content));
    let prev = null;
    try {
      prev = fs.readFileSync(abs);
    } catch {
      prev = null;
    }
    if (prev && prev.equals(next)) {
      this.unchanged.push(rel);
      return 'unchanged';
    }
    if (prev) {
      this.modified.push(rel);
      if (!this.dryRun) {
        const b = path.join(this.dir, 'files', rel);
        fs.mkdirSync(path.dirname(b), { recursive: true });
        fs.writeFileSync(b, prev);
      }
    } else {
      this.created.push(rel);
    }
    this.hashes[rel] = sha(next);
    if (!this.dryRun) {
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, next);
    }
    return prev ? 'modified' : 'created';
  }

  save(meta = {}) {
    if (this.dryRun || (!this.created.length && !this.modified.length)) return null;
    const manifest = { id: this.id, at: new Date().toISOString(), created: this.created, modified: this.modified, hashes: this.hashes, ...meta };
    writeJson(path.join(this.dir, 'manifest.json'), manifest);
    return manifest;
  }
}

export function listBackups(root) {
  let ids = [];
  try {
    ids = fs.readdirSync(backupsDir(root));
  } catch {
    return [];
  }
  return ids
    .map((id) => readJson(path.join(backupsDir(root), id, 'manifest.json'), null))
    .filter(Boolean)
    .sort((a, b) => a.id.localeCompare(b.id));
}

/** Undo one change set: put modified files back, delete files it created. */
export function restoreBackup(root, id) {
  const manifest = readJson(path.join(backupsDir(root), id, 'manifest.json'), null);
  if (!manifest) throw new Error(`No backup named ${id}. Run "${lh(root)} restore --list" to see them.`);
  const restored = [];
  const removed = [];
  const kept = [];
  for (const rel of manifest.modified) {
    const src = path.join(backupsDir(root), id, 'files', rel);
    const dst = path.join(root, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
    restored.push(rel);
  }
  for (const rel of manifest.created) {
    const abs = path.join(root, rel);
    try {
      // A file we created that has changed since (lessons, config edits) is kept in the backup, not lost.
      const now = fs.existsSync(abs) ? fs.readFileSync(abs) : null;
      if (now && manifest.hashes && manifest.hashes[rel] && sha(now) !== manifest.hashes[rel]) {
        const keep = path.join(backupsDir(root), id, 'kept', rel);
        fs.mkdirSync(path.dirname(keep), { recursive: true });
        fs.writeFileSync(keep, now);
        kept.push(rel);
      }
      fs.rmSync(abs, { force: true });
      removed.push(rel);
      pruneEmptyDirs(root, path.dirname(abs));
    } catch {
      // already gone
    }
  }
  return { restored, removed, kept, keptDir: path.join(backupsDir(root), id, 'kept') };
}

function pruneEmptyDirs(root, dir) {
  const stop = path.resolve(root);
  let d = path.resolve(dir);
  while (d.startsWith(stop) && d !== stop) {
    try {
      if (fs.readdirSync(d).length) return;
      fs.rmdirSync(d);
    } catch {
      return;
    }
    d = path.dirname(d);
  }
}

function sha(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}
