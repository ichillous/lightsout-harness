// Secrets for the owner portal: the owner's password hash and the API keys the owner saves.
// - Passwords: scrypt (node:crypto), a random salt each, compared in constant time.
// - API keys: AES-256-GCM. The key comes from ERP_PORTAL_KEY, or from a local key file made on first use
//   (owner-only, 0600). Only the last 4 characters are kept in the clear, for "saved: ****1234".
// Nothing here ever logs or returns a secret's value.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const SCRYPT = { N: 1 << 15, r: 8, p: 1, keylen: 64 };
const MAXMEM = 96 * 1024 * 1024;
export const MIN_PASSWORD = 12;

function scrypt(password, salt, { N, r, p, keylen }) {
  return new Promise((resolve, reject) => crypto.scrypt(String(password).normalize('NFC'), salt, keylen, { N, r, p, maxmem: MAXMEM }, (err, key) => (err ? reject(err) : resolve(key))));
}

/** "scrypt$N$r$p$salt$hash" (base64url). */
export async function hashPassword(password) {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD) throw new Error(`The password must be at least ${MIN_PASSWORD} characters.`);
  if (password.length > 1024) throw new Error('The password is too long (1,024 characters at most).');
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, SCRYPT);
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64url'), key.toString('base64url')].join('$');
}

export async function verifyPassword(password, stored) {
  if (typeof password !== 'string' || typeof stored !== 'string' || password.length > 1024) return false;
  const [kind, N, r, p, salt, hash] = stored.split('$');
  if (kind !== 'scrypt' || !salt || !hash) return false;
  const want = Buffer.from(hash, 'base64url');
  try {
    const got = await scrypt(password, Buffer.from(salt, 'base64url'), { N: Number(N), r: Number(r), p: Number(p), keylen: want.length });
    return got.length === want.length && crypto.timingSafeEqual(got, want);
  } catch {
    return false;
  }
}

/** Write a file only the owner can read (0600 where the OS has modes). */
export function writePrivate(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  for (let i = 0; ; i++) {
    try {
      fs.renameSync(tmp, file);
      break;
    } catch (err) {
      // Windows: a virus scanner can hold the file for a moment.
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(err.code) || i >= 8) {
        fs.rmSync(tmp, { force: true });
        throw err;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25 * (i + 1));
    }
  }
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    // Windows: modes are not enforced; the file is in the owner's own data folder.
  }
}

/**
 * The encryption key: ERP_PORTAL_KEY (64 hex characters, or any passphrase of 32+ characters), else a
 * key file next to the data (made on first use, 0600), else (no data folder: tests) a key in memory.
 */
export function loadKey({ env = process.env, keyFile = null } = {}) {
  const fromEnv = env.ERP_PORTAL_KEY;
  if (fromEnv) {
    if (/^[0-9a-f]{64}$/i.test(fromEnv)) return { key: Buffer.from(fromEnv, 'hex'), source: 'ERP_PORTAL_KEY' };
    if (fromEnv.length < 32) throw new Error('ERP_PORTAL_KEY must be 64 hex characters or a passphrase of 32 characters or more.');
    return { key: crypto.createHash('sha256').update(fromEnv).digest(), source: 'ERP_PORTAL_KEY' };
  }
  if (!keyFile) return { key: crypto.randomBytes(32), source: 'memory' };
  if (fs.existsSync(keyFile)) {
    const hex = fs.readFileSync(keyFile, 'utf8').trim();
    if (!/^[0-9a-f]{64}$/i.test(hex)) throw new Error(`The portal key file ${keyFile} is damaged. Restore it from a backup; without it the saved API keys can't be read.`);
    return { key: Buffer.from(hex, 'hex'), source: 'file' };
  }
  const key = crypto.randomBytes(32);
  writePrivate(keyFile, key.toString('hex') + '\n');
  return { key, source: 'file' };
}

/** { v, iv, tag, data, last4 }: what is saved for one secret value. */
export function seal(key, value) {
  const text = String(value);
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return { v: 1, iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64'), last4: text.length >= 8 ? text.slice(-4) : '' };
}

export function open(key, box) {
  if (!box || box.v !== 1) throw new Error('Unknown secret format.');
  const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(box.iv, 'base64'));
  d.setAuthTag(Buffer.from(box.tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(box.data, 'base64')), d.final()]).toString('utf8');
}

export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');

export function sameToken(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const x = crypto.createHash('sha256').update(a).digest();
  const y = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(x, y);
}
