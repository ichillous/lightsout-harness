// The command a person or Claude should type to run lightsout-harness, here and now.
// The package is not on npm yet, so a bare `npx lightsout-harness` fails. Every hint the hooks and
// the CLI print goes through lightsoutCommand(), which names the first form that works:
//   1. node .lightsout/bin/lightsout.mjs <cmd>               (this repo has the launcher `init` writes)
//   2. node "<CLAUDE_PLUGIN_ROOT>/cli/lightsout-harness.js" <cmd>   (running as the Claude Code plugin)
//   3. npx -y github:ichillous/lightsout-harness <cmd>       (anywhere with Node and the network)
// Zero dependencies, no side effects, never throws.
import fs from 'node:fs';
import path from 'node:path';

export const LAUNCHER_REL = '.lightsout/bin/lightsout.mjs';
export const GITHUB_CMD = 'npx -y github:ichillous/lightsout-harness';
const PLUGIN_CLI = path.join('cli', 'lightsout-harness.js');

const isFile = (f) => {
  try {
    return fs.statSync(f).isFile();
  } catch {
    return false;
  }
};

const quote = (p) => (/[\s"'&|;<>()$`!*?[\]{}~#]/.test(p) ? `"${p}"` : p);

/**
 * The launcher the nearest repo has, as a path to type from `dir`: `.lightsout/bin/lightsout.mjs`
 * at the repo root, or a relative path from a folder inside it. Null when there is none.
 */
export function findLauncher(dir) {
  let cur;
  try {
    cur = path.resolve(dir || process.cwd());
  } catch {
    return null;
  }
  for (let i = 0; i < 64; i++) {
    if (isFile(path.join(cur, LAUNCHER_REL))) {
      const rel = path.relative(path.resolve(dir || process.cwd()), cur).split(path.sep).join('/');
      return rel ? `${rel}/${LAUNCHER_REL}` : LAUNCHER_REL;
    }
    const up = path.dirname(cur);
    if (up === cur) break;
    cur = up;
  }
  return null;
}

/**
 * The command prefix that runs the CLI from `dir` (default: the hook's project folder, else here).
 * `env` is where CLAUDE_PLUGIN_ROOT comes from (default: this process's environment).
 */
export function lightsoutPrefix({ dir, env = process.env } = {}) {
  const from = dir || (env && env.CLAUDE_PROJECT_DIR) || process.cwd();
  const launcher = findLauncher(from);
  if (launcher) return `node ${quote(launcher)}`;
  const plugin = env && env.CLAUDE_PLUGIN_ROOT;
  if (plugin && isFile(path.join(plugin, PLUGIN_CLI))) return `node "${path.join(plugin, PLUGIN_CLI)}"`;
  return GITHUB_CMD;
}

/** The whole command, for example lightsoutCommand('graph up') -> 'node .lightsout/bin/lightsout.mjs graph up'. */
export function lightsoutCommand(sub = '', opts = {}) {
  const prefix = lightsoutPrefix(opts);
  return sub ? `${prefix} ${sub}` : prefix;
}
