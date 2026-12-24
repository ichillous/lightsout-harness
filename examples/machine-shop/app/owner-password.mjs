#!/usr/bin/env node
// Set or change the owner portal password, from a terminal on this computer (never from the web).
//
//   npm run owner-password            # asks twice; what you type is not shown
//   ERP_DATA=path/to/erp.json npm run owner-password
//
// Not a terminal (a script)? It reads one line from stdin. The password is never printed or logged.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPortal } from './portal.mjs';
import { MIN_PASSWORD } from './vault.mjs';

const APP_DIR = path.dirname(fileURLToPath(import.meta.url));
const dataFile = process.env.ERP_DATA || path.join(APP_DIR, '..', 'data', 'erp.json');

/** Read a line without echoing it (TTY), or one line from a pipe. */
function ask(prompt) {
  return new Promise((resolve, reject) => {
    const input = process.stdin;
    if (!input.isTTY) {
      let buf = '';
      input.setEncoding('utf8');
      input.on('data', (d) => (buf += d));
      input.on('end', () => resolve(buf.split(/\r?\n/)[0]));
      input.on('error', reject);
      return;
    }
    process.stdout.write(prompt);
    input.setRawMode(true);
    input.resume();
    input.setEncoding('utf8');
    let value = '';
    const onData = (ch) => {
      for (const c of ch) {
        if (c === '\r' || c === '\n') {
          input.setRawMode(false);
          input.pause();
          input.removeListener('data', onData);
          process.stdout.write('\n');
          return resolve(value);
        }
        if (c === '\u0003') {
          input.setRawMode(false);
          process.stdout.write('\n');
          process.exit(130);
        }
        if (c === '\u007f' || c === '\b') value = value.slice(0, -1);
        else if (c >= ' ') value += c;
      }
    };
    input.on('data', onData);
  });
}

async function main() {
  const portal = createPortal({ dataDir: path.dirname(dataFile), erp: null, store: null });
  console.log(portal.hasOwner() ? 'Change the owner portal password.' : 'Set the owner portal password.');
  console.log(`Use at least ${MIN_PASSWORD} characters. A few unrelated words make a good one.`);
  const first = await ask('New password: ');
  if (process.stdin.isTTY) {
    const again = await ask('Type it again: ');
    if (again !== first) {
      console.error('The two did not match. Nothing changed.');
      process.exit(1);
    }
  }
  try {
    await portal.setOwnerPassword(first);
  } catch (err) {
    console.error(`${err.message} Nothing changed.`);
    process.exit(1);
  }
  console.log('Owner password saved. Open the ERP and go to /portal to sign in. Anyone signed in before is signed out.');
}

main().catch((err) => {
  console.error(`Could not save the password: ${err.message}`);
  process.exit(1);
});
