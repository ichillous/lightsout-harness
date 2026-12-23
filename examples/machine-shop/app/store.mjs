// A JSON-file store. Every write is one transaction: the whole new state goes to a temp file,
// is flushed to disk, then renamed over the old file. A crash leaves the old file or the new one,
// never half of each. Node runs one transaction at a time, so writes never interleave.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const RETRY = new Set(['EPERM', 'EACCES', 'EBUSY']);
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Write JSON atomically. On Windows a virus scanner can hold the file for a moment, so retry the rename. */
export function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeSync(fd, JSON.stringify(value));
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  for (let i = 0; ; i++) {
    try {
      fs.renameSync(tmp, file);
      return;
    } catch (err) {
      if (!RETRY.has(err.code) || i >= 8) {
        fs.rmSync(tmp, { force: true });
        throw err;
      }
      pause(25 * (i + 1));
    }
  }
}

/**
 * Open the store. `file` null keeps it in memory (tests). `seed()` makes the first state.
 * read() returns the current state: treat it as read-only.
 * transaction(fn) runs fn on a copy; if fn throws, nothing changes.
 */
export function openStore({ file = null, seed = () => ({}) } = {}) {
  let db;
  if (file && fs.existsSync(file)) db = JSON.parse(fs.readFileSync(file, 'utf8'));
  else {
    db = seed();
    if (file) writeJsonAtomic(file, db);
  }
  return {
    file,
    read: () => db,
    transaction(fn) {
      const draft = structuredClone(db);
      const result = fn(draft);
      if (file) writeJsonAtomic(file, draft);
      db = draft;
      return result;
    }
  };
}
