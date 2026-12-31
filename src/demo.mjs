// `lightsout-harness demo machine-shop`: see the ERP blueprint work, end to end.
//   default   copy the finished example to a new folder, start the ERP and its MCP ops server,
//             and run a scripted day in the plant over MCP. Needs no Claude account.
//   --build   copy only the plant's one-paragraph description to a new git repo and run the
//             factory on it (run --blueprint erp), so Claude builds the ERP for real.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { listFiles } from './lib/blueprints.mjs';
import { run as runFactory, EXIT } from './run.mjs';
import { lh } from './lib/launcher.mjs';

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const EXAMPLES_DIR = path.join(PKG, 'examples');
export const DEMOS = {
  'machine-shop': { title: 'A 20-person machine shop: CNC mill, lathe, bar stock, aerospace lots, UPS', dir: 'machine-shop', blueprint: 'erp' }
};
/** Never copied: the demo's own data, installed packages, and anything that looks like a secret. */
const SKIP = [/^data\//, /(^|\/)node_modules\//, /(^|\/)\.env(\..*)?$/, /\.tmp$/];

const setupError = (msg) => Object.assign(new Error(msg), { exit: EXIT.SETUP });

/** The first free folder name: machine-shop-demo, machine-shop-demo-2, ... */
export function freshDir(parent, base) {
  for (let n = 1; ; n++) {
    const dir = path.join(parent, n === 1 ? base : `${base}-${n}`);
    if (!fs.existsSync(dir)) return dir;
  }
}

/** Copy the example's files (minus SKIP). Returns the relative paths copied. */
export function copyExample(src, dest, { only } = {}) {
  const files = listFiles(src).filter((rel) => !SKIP.some((re) => re.test(rel)) && (!only || only.includes(rel)));
  for (const rel of files) {
    const to = path.join(dest, ...rel.split('/'));
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(src, ...rel.split('/')), to);
  }
  return files;
}

/** What the factory is asked to build from the plant paragraph. */
export function buildRequest(plantText) {
  return [
    'Build this plant its own ERP, with the erp blueprint. The owner described the plant in plain words:',
    '',
    plantText.trim(),
    '',
    'Write erp.config.json from the description first (plant-to-config guide), then the modules it turns on.',
    'Serve the REST API at http://localhost:3000/api with the routes listed in ops/mcp/README.md, so the MCP ops server can run the plant.'
  ].join('\n');
}

function git(cwd, args) {
  return execFileSync('git', args, { cwd, stdio: 'pipe', encoding: 'utf8', windowsHide: true }).trim();
}

/** Make the folder a git repo with one commit, using the person's git identity, or a local demo one. */
function initRepo(dir) {
  git(dir, ['init', '-q']);
  try {
    git(dir, ['checkout', '-q', '-b', 'main']);
  } catch {
    // already on main
  }
  let named = '';
  try {
    named = git(dir, ['config', 'user.email']);
  } catch {
    named = '';
  }
  if (!named) {
    git(dir, ['config', 'user.name', 'lightsout demo']);
    git(dir, ['config', 'user.email', 'demo@localhost']);
  }
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'The plant, in plain words', '--no-verify']);
}

/**
 * Run a demo. Returns { exit, dir, ... }. opts: cwd, dir (target folder), build, serve, log,
 * and for --build the run options (minutes, usd, rounds, engine, ship, claudeBin).
 * runImpl and runDemoImpl replace the factory run and the demo runner (tests).
 */
export async function demo(name, opts = {}) {
  const log = opts.log || console.log;
  const key = String(name || 'machine-shop').toLowerCase();
  const d = DEMOS[key];
  if (!d) throw setupError(`No demo named "${name}". Demos: ${Object.keys(DEMOS).join(', ')}.`);
  const src = path.join(EXAMPLES_DIR, d.dir);
  if (!fs.existsSync(path.join(src, 'plant.md'))) throw setupError(`The ${key} demo files are missing from this install (${src}).`);
  const cwd = opts.cwd || process.cwd();

  let dir;
  if (opts.dir) {
    dir = path.resolve(cwd, opts.dir);
    if (fs.existsSync(dir) && fs.readdirSync(dir).length) throw setupError(`${dir} is not empty. Pick a new folder with --dir, or leave --dir out.`);
  } else dir = freshDir(cwd, `${key}-demo${opts.build ? '-build' : ''}`);
  fs.mkdirSync(dir, { recursive: true });
  const plant = fs.readFileSync(path.join(src, 'plant.md'), 'utf8');

  if (opts.build) {
    copyExample(src, dir, { only: ['plant.md'] });
    initRepo(dir);
    log(`New repo for the build: ${dir}`);
    log('It holds only plant.md. Claude now builds the ERP from that paragraph (this uses your Claude plan).');
    log('');
    const runImpl = opts.runImpl || runFactory;
    const summary = await runImpl(buildRequest(plant), {
      cwd: dir,
      blueprint: d.blueprint,
      ship: opts.ship || 'none',
      minutes: opts.minutes,
      usd: opts.usd,
      rounds: opts.rounds,
      engine: opts.engine,
      claudeBin: opts.claudeBin,
      log
    });
    log('');
    log(`Compare what Claude built with the reference ERP in ${path.join(src, 'app')}.`);
    return { exit: summary.exit, dir, summary };
  }

  const copied = copyExample(src, dir);
  log(`Copied the ${key} demo to ${dir} (${copied.length} files).`);
  log(`The plant, in the owner's words: "${plant.trim().split(/(?<=\.)\s/)[0]} ..."`);
  log('');
  const runDemo = opts.runDemoImpl || (await import(pathToFileURL(path.join(dir, 'demo', 'run-demo.mjs')).href)).runDemo;
  const r = await runDemo({ dir, log, serve: !!opts.serve, waitForStop: opts.waitForStop });
  if (!r.ok) {
    log(`The demo stopped: ${r.error}`);
    return { exit: EXIT.RED, dir, ...r };
  }
  log(`Done: Claude made ${r.result.changes} changes over MCP in ${r.result.steps} tool calls. Every process is stopped.`);
  log(`Look around: cd "${path.relative(cwd, dir) || '.'}" && npm start   (then open http://127.0.0.1:3000)`);
  log(`Have Claude build it from the paragraph: ${lh(cwd)} demo machine-shop --build`);
  return { exit: EXIT.GREEN, dir, ...r };
}
