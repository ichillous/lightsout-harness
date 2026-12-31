// The repo-local launcher, so every command works without npm.
//
// The package is not on npm yet, so `npx lightsout-harness` fails. Instead:
// - In plugin skills, Claude Code puts the plugin's own folder in place of ${CLAUDE_PLUGIN_ROOT},
//   so skills say PLUGIN_CMD and it runs the installed plugin's CLI.
// - `init` copies skills, agents and blueprints into the repo, where nothing is put in place of
//   ${CLAUDE_PLUGIN_ROOT}. So it writes a small launcher, .lightsout/bin/lightsout.mjs (plus
//   `lightsout` and `lightsout.cmd` shims), and turns PLUGIN_CMD into REPO_CMD in the copies.
import path from 'node:path';
import { GITHUB_CMD, lightsoutCommand, lightsoutPrefix } from '../../harness/hooks/lib/cli-command.mjs';

// What to print in a hint: the launcher when the repo has one, the plugin's copy, else GitHub.
export { GITHUB_CMD, lightsoutCommand, lightsoutPrefix };
/** Short form for hint text: `${lh(root)} graph up`. `dir` is the folder the person types it in. */
export const lh = (dir) => lightsoutPrefix({ dir });

/** How plugin skill text runs the CLI. Claude Code fills in ${CLAUDE_PLUGIN_ROOT} when it loads a skill. */
export const PLUGIN_CMD = 'node "${CLAUDE_PLUGIN_ROOT}/cli/lightsout-harness.js"';
/** How text inside a repo set up by `init` runs the CLI (from the repo root). */
export const REPO_CMD = 'node .lightsout/bin/lightsout.mjs';

export const LAUNCHER_DIR = '.lightsout/bin';
export const LAUNCHER = `${LAUNCHER_DIR}/lightsout.mjs`;
export const LAUNCHER_SH = `${LAUNCHER_DIR}/lightsout`;
export const LAUNCHER_CMD = `${LAUNCHER_DIR}/lightsout.cmd`;
/** Where init records the copy of the harness it ran from. In .lightsout/state/, so never committed. */
export const HARNESS_STATE = '.lightsout/state/harness.json';

/** Turn plugin text into repo text: PLUGIN_CMD and the npm form of the command become REPO_CMD. */
export function forRepo(text) {
  return String(text).split(PLUGIN_CMD).join(REPO_CMD).replace(/\bnpx (?:-y )?lightsout-harness\b/g, REPO_CMD);
}

/** The state file init writes: where this computer's copy of the harness lives. Keeps the plugin's note. */
export function harnessState(pkgRoot, version, previous = null) {
  const keep = previous && typeof previous.plugin === 'string' ? { plugin: previous.plugin } : {};
  return JSON.stringify({ root: path.resolve(pkgRoot), version, ...keep }, null, 2) + '\n';
}

/**
 * The launcher itself. It holds no path from this computer, so it is safe to commit: a teammate
 * who clones the repo gets a launcher that finds their own copy.
 */
export const LAUNCHER_SOURCE = `#!/usr/bin/env node
// lightsout launcher, written by "lightsout-harness init". Safe to commit: it holds no paths from this computer.
// Usage, from the repo root:  node .lightsout/bin/lightsout.mjs <command>   (for example: doctor, context "x", build "...")
// It runs the lightsout-harness CLI from the first place it finds:
//   1. LIGHTSOUT_HOME, a folder with a copy of lightsout-harness
//   2. the copy that last ran "init" here (.lightsout/state/harness.json, not committed)
//   3. the Claude Code plugin (the copy its session hook noted in that file, else the newest
//      lightsout-harness under ~/.claude/plugins)
//   4. npx -y github:ichillous/lightsout-harness (downloads it from GitHub; needs the network)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const CLI = path.join('cli', 'lightsout-harness.js');
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const isHarness = (dir) => Boolean(dir) && (readJson(path.join(dir, 'package.json')) || {}).name === 'lightsout-harness' && fs.existsSync(path.join(dir, CLI));
const version = (dir) => String((readJson(path.join(dir, 'package.json')) || {}).version || '0').split(/[.-]/).map((n) => parseInt(n, 10) || 0);
const newer = (a, b) => { const x = version(a); const y = version(b); for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (y[i] || 0) - (x[i] || 0); return 0; };
const dirs = (d) => { try { return fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(d, e.name)); } catch { return []; } };

function pluginCopies() {
  const base = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'plugins');
  const out = [];
  for (const market of dirs(path.join(base, 'cache'))) for (const plugin of dirs(market)) for (const v of dirs(plugin)) out.push(v);
  out.push(...dirs(path.join(base, 'marketplaces')));
  return out.filter(isHarness).sort(newer);
}

const state = readJson(path.join(repo, '.lightsout', 'state', 'harness.json')) || {};
const found = [process.env.LIGHTSOUT_HOME, state.root, process.env.CLAUDE_PLUGIN_ROOT, state.plugin, ...pluginCopies()].find(isHarness);
const args = process.argv.slice(2);
let r;
if (found) {
  r = spawnSync(process.execPath, [path.join(found, CLI), ...args], { stdio: 'inherit' });
} else {
  process.stderr.write('lightsout: no copy of lightsout-harness on this computer, so running it from GitHub with npx.\\n');
  const nodeDir = path.dirname(process.execPath);
  const npxCli = [path.join(nodeDir, 'node_modules', 'npm', 'bin', 'npx-cli.js'), path.join(nodeDir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npx-cli.js')].find((f) => fs.existsSync(f));
  const pkg = ['-y', 'github:ichillous/lightsout-harness', ...args];
  r = npxCli ? spawnSync(process.execPath, [npxCli, ...pkg], { stdio: 'inherit' }) : spawnSync('npx', pkg, { stdio: 'inherit' });
}
if (r.error) process.stderr.write(\`lightsout: could not start it (\${r.error.message}). Install Node.js 18.17 or newer, then try again.\\n\`);
process.exit(r.status ?? 1);
`;

/** macOS and Linux: `.lightsout/bin/lightsout <command>`. */
export const LAUNCHER_SH_SOURCE = `#!/bin/sh
# lightsout launcher for macOS and Linux. Runs lightsout.mjs next to it with Node.
exec node "$(dirname "$0")/lightsout.mjs" "$@"
`;

/** Windows: `.lightsout\\bin\\lightsout <command>`. CRLF so cmd.exe reads it well. */
export const LAUNCHER_CMD_SOURCE = '@echo off\r\nrem lightsout launcher for Windows. Runs lightsout.mjs next to it with Node.\r\nnode "%~dp0lightsout.mjs" %*\r\n';
