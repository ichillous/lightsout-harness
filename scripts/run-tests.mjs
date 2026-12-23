// Runs every test/*.test.mjs and examples/*/test/*.test.mjs with node:test. Works the same on every OS and Node 18+.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const testsIn = (dir) =>
  fs.existsSync(path.join(root, dir))
    ? fs
        .readdirSync(path.join(root, dir))
        .filter((f) => f.endsWith('.test.mjs'))
        .map((f) => path.join(dir, f))
    : [];
// The repo's tests, plus each example's own tests (examples/<name>/test/).
const examples = fs.existsSync(path.join(root, 'examples')) ? fs.readdirSync(path.join(root, 'examples')) : [];
const files = [...testsIn('test'), ...examples.flatMap((e) => testsIn(path.join('examples', e, 'test')))];
const r = spawnSync(process.execPath, ['--test', ...files], { cwd: root, stdio: 'inherit' });
process.exit(r.status ?? 1);
