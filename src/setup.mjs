// `lightsout-harness setup`: gets a fresh computer ready. Installs what's missing with the right
// commands for this machine (Homebrew on Mac, winget on Windows, the package manager on Linux),
// walks through the sign-ins, then adds the harness to the repo you're in.
// Plain Node, no dependencies. The planner is pure so every OS can be tested from any OS.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { repoRoot } from '../harness/hooks/lib/git.mjs';
import { init } from './init.mjs';
import { planNeo4jInstall, dockerState, javaMajor, findNeo4jBin, graphUp } from './lib/neo4j-setup.mjs';
import { syncAll } from '../harness/hooks/lib/graph-sync.mjs';
import { loadConfig } from '../harness/hooks/lib/common.mjs';
import { lh } from './lib/launcher.mjs';

export const PROFILES = ['core', 'full'];

const CLAUDE_SCRIPT = { posix: 'curl -fsSL https://claude.ai/install.sh | bash', powershell: 'irm https://claude.ai/install.ps1 | iex' };
const UV_SCRIPT = { posix: 'curl -LsSf https://astral.sh/uv/install.sh | sh', powershell: 'irm https://astral.sh/uv/install.ps1 | iex' };
const HOMEBREW_LINE = '/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"';

/**
 * Everything a non-technical person needs, in install order.
 * profile "core" is what the harness itself needs; "full" adds the extras (Graphify, Neo4j).
 */
export const TOOLS = [
  { id: 'git', name: 'Git', why: 'keeps every version of your code', profile: 'core', bins: ['git'], pkg: { brew: 'git', winget: 'Git.Git', apt: 'git', dnf: 'git', pacman: 'git', zypper: 'git', apk: 'git' }, url: 'https://git-scm.com/downloads' },
  { id: 'claude', name: 'Claude Code', why: 'is the AI that writes the code', profile: 'core', bins: ['claude'], script: CLAUDE_SCRIPT, url: 'https://code.claude.com/docs/en/setup' },
  { id: 'gh', name: 'GitHub CLI', why: 'lets Claude open pull requests on GitHub', profile: 'core', bins: ['gh'], pkg: { brew: 'gh', winget: 'GitHub.cli', apt: 'gh', dnf: 'gh', pacman: 'github-cli', zypper: 'gh', apk: 'github-cli' }, url: 'https://cli.github.com' },
  { id: 'uv', name: 'uv', why: 'installs Graphify and the Python it needs', profile: 'full', bins: ['uv'], pkg: { brew: 'uv', winget: 'astral-sh.uv' }, script: UV_SCRIPT, url: 'https://docs.astral.sh/uv/' },
  {
    id: 'graphify',
    name: 'Graphify',
    why: 'turns your code and docs into a knowledge graph Claude can search',
    profile: 'full',
    bins: ['graphify'],
    needs: 'uv',
    custom: {
      posix: 'uv tool install --python 3.12 graphifyy && graphify install',
      powershell: 'uv tool install --python 3.12 graphifyy; if ($LASTEXITCODE -eq 0) { graphify install --platform windows }'
    },
    url: 'https://github.com/safishamsi/graphify'
  },
  {
    id: 'neo4j',
    name: 'Neo4j',
    why: 'is the graph database that holds the code graph for big codebases and feeds the dashboard',
    profile: 'core',
    optional: true,
    bins: ['neo4j'],
    plan: 'neo4j',
    url: 'https://neo4j.com/docs/operations-manual/current/installation/',
    linuxUrl: 'https://neo4j.com/docs/operations-manual/current/installation/linux/'
  }
];

const OS_NAMES = { mac: 'macOS', windows: 'Windows', linux: 'Linux' };
const PM_NAMES = { brew: 'Homebrew', winget: 'winget', apt: 'apt', dnf: 'dnf', pacman: 'pacman', zypper: 'zypper', apk: 'apk' };
const LINUX_PMS = [
  ['apt', 'apt-get'],
  ['dnf', 'dnf'],
  ['pacman', 'pacman'],
  ['zypper', 'zypper'],
  ['apk', 'apk']
];

export function osKind(platform = process.platform) {
  if (platform === 'darwin') return 'mac';
  if (platform === 'win32') return 'windows';
  return 'linux';
}

/** Folders where installers put programs; added to PATH so new tools are found right away. */
export function extraPathDirs({ os: kind = osKind(), home = os.homedir(), env = process.env } = {}) {
  const dirs = [path.join(home, '.local', 'bin'), path.join(home, '.lightsout', 'node', 'bin')];
  if (kind === 'mac') dirs.push('/opt/homebrew/bin', '/usr/local/bin');
  if (kind === 'windows') {
    if (env.LOCALAPPDATA) dirs.push(path.join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links'));
    if (env.ProgramFiles) dirs.push(path.join(env.ProgramFiles, 'nodejs'), path.join(env.ProgramFiles, 'Git', 'cmd'), path.join(env.ProgramFiles, 'GitHub CLI'));
  }
  return dirs;
}

/** True when a program with this name is on PATH. Pure Node, no `which`. */
export function onPath(name, { env = process.env, platform = process.platform } = {}) {
  const sep = platform === 'win32' ? ';' : ':';
  const exts = platform === 'win32' ? (env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean) : [''];
  const dirs = String(env.PATH || env.Path || '').split(sep).filter(Boolean);
  for (const d of dirs) {
    for (const ext of platform === 'win32' ? ['', ...exts] : exts) {
      const p = path.join(d, name + ext);
      if (platform === 'win32') {
        // winget.exe is an App Execution Alias: a reparse point that stat can't follow, so only ask whether it exists.
        if (ext !== '' && fs.existsSync(p)) {
          try {
            if (!fs.lstatSync(p).isDirectory()) return true;
          } catch {
            // vanished
          }
        }
        continue;
      }
      try {
        const st = fs.statSync(p);
        if (st.isFile() && (st.mode & 0o111) !== 0) return true;
      } catch {
        // not here
      }
    }
  }
  return false;
}

export function detectPackageManager({ os: kind = osKind(), has = (b) => onPath(b) } = {}) {
  if (kind === 'mac') return has('brew') ? 'brew' : null;
  if (kind === 'windows') return has('winget') ? 'winget' : null;
  for (const [pm, bin] of LINUX_PMS) if (has(bin)) return pm;
  return null;
}

function pmCommand(pm, id, sudo, firstApt) {
  switch (pm) {
    case 'brew':
      return `brew install ${id}`;
    case 'winget':
      return `winget install --id ${id} -e --source winget --accept-package-agreements --accept-source-agreements`;
    case 'apt':
      return `${firstApt ? `${sudo}apt-get update -qq && ` : ''}${sudo}apt-get install -y ${id}`;
    case 'dnf':
      return `${sudo}dnf install -y ${id}`;
    case 'pacman':
      return `${sudo}pacman -S --noconfirm --needed ${id}`;
    case 'zypper':
      return `${sudo}zypper --non-interactive install ${id}`;
    case 'apk':
      return `${sudo}apk add ${id}`;
    default:
      return null;
  }
}

/**
 * Pure: decides what to do for each tool on this machine.
 * Returns [{ id, name, why, action: 'present'|'install'|'manual', shell?, cmd?, note? }].
 * - os: 'mac' | 'windows' | 'linux'; pm: package manager or null
 * - present: { [id]: true } for tools already installed
 * - sudo: '' when root, 'sudo ' otherwise; sudoOk: false when sudo would need a password and nobody can type it
 */
export function planSetup({ os: kind, pm, profile = 'core', present = {}, sudo = 'sudo ', sudoOk = true, docker = null, java = null }) {
  const shell = kind === 'windows' ? 'powershell' : 'posix';
  const wanted = TOOLS.filter((t) => profile === 'full' || t.profile === 'core');
  const steps = [];
  let firstApt = true;
  const willHave = new Set(Object.keys(present).filter((k) => present[k]));
  for (const t of wanted) {
    const base = { id: t.id, name: t.name, why: t.why, optional: !!t.optional || t.profile !== 'core' };
    if (t.plan === 'neo4j') {
      const n = planNeo4jInstall({ os: kind, pm, docker, java, present: !!present[t.id], sudo, sudoOk });
      steps.push({ ...base, ...n });
      if (n.action !== 'manual') willHave.add(t.id);
      continue;
    }
    if (present[t.id]) {
      steps.push({ ...base, action: 'present' });
      continue;
    }
    const manualUrl = kind === 'linux' && t.linuxUrl ? t.linuxUrl : t.url;
    let cmd = null;
    let note;
    if (t.custom) {
      if (t.needs && !willHave.has(t.needs)) note = `Needs ${t.needs} first.`;
      else cmd = t.custom[shell];
    } else if (pm && t.pkg && t.pkg[pm]) {
      const usesSudo = !['brew', 'winget'].includes(pm);
      if (usesSudo && !sudoOk) note = `Run this yourself (it asks for your password): ${pmCommand(pm, t.pkg[pm], sudo, firstApt)}`;
      else cmd = pmCommand(pm, t.pkg[pm], sudo, firstApt);
      if (pm === 'apt') firstApt = false;
    } else if (t.script) {
      cmd = t.script[shell];
    } else if (kind === 'mac' && !pm && t.pkg && t.pkg.brew) {
      note = `Install Homebrew first (paste this in Terminal, it asks for your Mac password): ${HOMEBREW_LINE}`;
    }
    if (cmd) {
      steps.push({ ...base, action: 'install', shell, cmd });
      willHave.add(t.id);
    } else steps.push({ ...base, action: 'manual', note: note || `Install it from ${manualUrl}` });
  }
  return steps;
}

/** What's already installed. For Neo4j that means a server this harness can start (not only Neo4j Desktop). */
export function detectPresent({ os: kind = osKind(), env = process.env, has = (b) => onPath(b, { env }) } = {}) {
  const present = {};
  for (const t of TOOLS) present[t.id] = t.bins.some((b) => has(b));
  if (!present.neo4j) present.neo4j = !!findNeo4jBin({ env, platform: kind === 'windows' ? 'win32' : kind === 'mac' ? 'darwin' : 'linux', onPath: has });
  return present;
}

/** Neo4j Desktop is an app, not a server the harness can start; doctor mentions it when it's there. */
export function detectNeo4jDesktop({ os: kind = osKind(), env = process.env } = {}) {
  if (kind === 'windows') {
    const roots = [env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs'), env.ProgramFiles].filter(Boolean);
    return roots.some((r) => {
      try {
        return fs.readdirSync(r).some((e) => /neo4j desktop/i.test(e));
      } catch {
        return false;
      }
    });
  }
  if (kind === 'mac') return fs.existsSync('/Applications/Neo4j Desktop.app') || fs.existsSync('/Applications/Neo4j Desktop 2.app');
  return false;
}

export const PATH_BLOCK_START = '# >>> lightsout-harness >>>';
export const PATH_BLOCK_END = '# <<< lightsout-harness <<<';

/** Pure: returns rc-file text with our PATH block added or replaced. */
export function withPathBlock(text, dirs) {
  const block = `${PATH_BLOCK_START}\n${dirs.map((d) => `export PATH="${d}:$PATH"`).join('\n')}\n${PATH_BLOCK_END}\n`;
  const re = new RegExp(`${PATH_BLOCK_START.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\s\\S]*?${PATH_BLOCK_END.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\n?`);
  if (re.test(text)) return text.replace(re, block);
  return `${text}${text && !text.endsWith('\n') ? '\n' : ''}${text ? '\n' : ''}${block}`;
}

/** So new terminals find the tools too. Mac/Linux: a marked block in the shell start files. Windows: the user PATH. */
export function persistPath({ os: kind = osKind(), home = os.homedir(), dryRun = false, log = console.log } = {}) {
  const dirs = [path.join(home, '.local', 'bin'), path.join(home, '.lightsout', 'node', 'bin')].filter((d) => fs.existsSync(d));
  if (!dirs.length) return [];
  if (kind === 'windows') {
    const winDir = path.join(home, '.local', 'bin');
    if (!fs.existsSync(winDir) || dryRun) return [];
    const ps = `$d='${winDir.replace(/'/g, "''")}'; $p=[Environment]::GetEnvironmentVariable('Path','User'); if (-not (($p -split ';') -contains $d)) { [Environment]::SetEnvironmentVariable('Path', ($(if ($p) { "$p;$d" } else { $d })), 'User') }`;
    spawnSync('powershell', ['-NoProfile', '-Command', ps], { stdio: 'ignore', windowsHide: true });
    return [winDir];
  }
  const files = kind === 'mac' ? ['.zshrc', '.bash_profile'] : ['.bashrc', '.profile'];
  const changed = [];
  for (const f of files) {
    const p = path.join(home, f);
    const exists = fs.existsSync(p);
    if (!exists && !(kind === 'mac' && f === '.zshrc') && !(kind === 'linux' && f === '.profile')) continue;
    const before = exists ? fs.readFileSync(p, 'utf8') : '';
    const after = withPathBlock(before, dirs);
    if (after === before) continue;
    if (!dryRun) fs.writeFileSync(p, after);
    changed.push(p);
  }
  if (changed.length) log(`  Saved the tool folders to ${changed.map((c) => path.basename(c)).join(' and ')} so new terminals find them.`);
  return changed;
}

/** Pick up PATH changes made by installers without opening a new terminal. */
export function refreshPath({ os: kind = osKind(), env = process.env } = {}) {
  const sep = kind === 'windows' ? ';' : ':';
  const parts = String(env.PATH || env.Path || '').split(sep).filter(Boolean);
  if (kind === 'windows') {
    const r = spawnSync('powershell', ['-NoProfile', '-Command', "[Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')"], { encoding: 'utf8', windowsHide: true, timeout: 20000 });
    if (r.status === 0) parts.push(...r.stdout.trim().split(';').filter(Boolean));
  }
  const merged = [...new Set([...extraPathDirs({ os: kind, env }), ...parts])];
  env.PATH = merged.join(sep);
  return env.PATH;
}

function runShell(shell, cmd, { env = process.env } = {}) {
  const r =
    shell === 'powershell'
      ? spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', cmd], { stdio: 'inherit', env, windowsHide: false })
      : spawnSync('bash', ['-c', cmd], { stdio: 'inherit', env });
  return r.status === 0;
}

function quiet(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true, timeout: 30000, shell: process.platform === 'win32' });
  return r.status === 0;
}

function sudoState() {
  if (osKind() === 'windows' || osKind() === 'mac') return { sudo: '', sudoOk: true };
  if (typeof process.getuid === 'function' && process.getuid() === 0) return { sudo: '', sudoOk: true };
  if (!onPath('sudo')) return { sudo: '', sudoOk: false };
  const passwordless = spawnSync('sudo', ['-n', 'true'], { stdio: 'ignore' }).status === 0;
  return { sudo: 'sudo ', sudoOk: passwordless || !!process.stdin.isTTY };
}

/**
 * Sign-ins. Never reads, prints or stores a secret: each tool runs its own browser sign-in.
 * Interactive terminal: starts the sign-in. Otherwise (for example when Claude runs this): says exactly what to type.
 */
export function signIns({ interactive, dryRun, log, env = process.env }) {
  const rows = [];
  const claudeIn = onPath('claude', { env }) && quiet('claude', ['auth', 'status']);
  if (claudeIn) rows.push({ ok: true, what: 'Claude Code is signed in' });
  else if (!onPath('claude', { env })) rows.push({ ok: false, what: 'Claude Code sign-in', fix: 'Install Claude Code first (see above), then run: claude auth login' });
  else if (interactive && !dryRun) {
    log('\n  Claude Code: your browser opens. Sign in with your Claude account (Pro, Max, Team or Enterprise), then come back here.');
    const ok = spawnSync('claude', ['auth', 'login'], { stdio: 'inherit', shell: process.platform === 'win32' }).status === 0;
    rows.push({ ok, what: 'Claude Code sign-in', fix: 'Open a new terminal and run: claude auth login' });
  } else rows.push({ ok: false, what: 'Claude Code sign-in', fix: 'Open a terminal and run: claude auth login   (your browser opens; sign in with your Claude account)' });

  if (onPath('gh', { env })) {
    const ghIn = quiet('gh', ['auth', 'status']) || !!env.GH_TOKEN || !!env.GITHUB_TOKEN;
    if (ghIn) rows.push({ ok: true, what: 'GitHub is signed in' });
    else if (interactive && !dryRun) {
      log('\n  GitHub: your browser opens. Copy the 8-letter code it shows, paste it on the GitHub page, then come back here.');
      const ok = spawnSync('gh', ['auth', 'login', '--web', '--git-protocol', 'https'], { stdio: 'inherit', shell: process.platform === 'win32' }).status === 0;
      rows.push({ ok, what: 'GitHub sign-in', fix: 'Open a new terminal and run: gh auth login --web' });
    } else rows.push({ ok: false, what: 'GitHub sign-in', fix: 'Open a terminal and run: gh auth login --web   (your browser opens; enter the code it shows)' });
  }

  rows.push({
    ok: !!env.BITBUCKET_TOKEN,
    optional: true,
    what: env.BITBUCKET_TOKEN ? 'BITBUCKET_TOKEN is set (value not shown)' : 'Bitbucket (only if your code lives on Bitbucket)',
    fix: 'Make an API token in Bitbucket (Personal settings > API tokens) and save it as the BITBUCKET_TOKEN environment variable.'
  });
  return rows;
}

/**
 * Runs the setup. Options: profile 'core'|'full', dryRun, signIn (default true), initRepo (default true),
 * graph (default true: start this repo's Neo4j and fill it after init).
 * Returns { ok, steps, signins }. ok is false only when a core tool is still missing.
 */
export async function setup({ cwd = process.cwd(), profile = 'core', dryRun = false, signIn = true, initRepo = true, graph = true, log = console.log, env = process.env } = {}) {
  if (!PROFILES.includes(profile)) throw new Error(`--profile must be one of: ${PROFILES.join(', ')}`);
  const kind = osKind();
  refreshPath({ os: kind, env });
  const pm = detectPackageManager({ os: kind, has: (b) => onPath(b, { env }) });
  const { sudo, sudoOk } = sudoState();
  const interactive = !!(process.stdin.isTTY && process.stdout.isTTY);

  log(`lightsout-harness setup · ${OS_NAMES[kind]} (${process.arch}) · ${pm ? `using ${PM_NAMES[pm]}` : 'no package manager found'}${dryRun ? ' · dry run, nothing is installed' : ''}`);
  log(profile === 'full' ? 'Installing: the basics, Neo4j for the code graph, plus Graphify.' : 'Installing: the basics and Neo4j for the code graph. Add --full for Graphify too.');
  if (!dryRun) log('These are free tools. Each comes with its own license, which you accept by installing it.');

  const [major, minor] = process.versions.node.split('.').map(Number);
  const nodeOk = major > 18 || (major === 18 && minor >= 17);
  log(`\n${nodeOk ? 'ok  ' : 'FIX '} Node.js ${process.versions.node}${nodeOk ? '' : ' is too old. Run the one-line installer from the README again.'}`);

  const docker = dockerState();
  const java = kind === 'windows' ? javaMajor() : null;
  const steps = planSetup({ os: kind, pm, profile, present: detectPresent({ os: kind, env }), sudo, sudoOk, docker, java });
  steps.forEach((s, i) => {
    const n = `[${i + 1}/${steps.length}] ${s.name}`;
    if (s.action === 'present') {
      log(`${n}: already installed.`);
      s.done = true;
    } else if (s.action === 'manual') {
      log(`${n}: can't install it automatically here. ${s.note}`);
    } else if (dryRun) {
      log(`${n}: would install it. It ${s.why}. Command:\n      ${s.cmd}`);
    } else {
      log(`\n${n}: installing. It ${s.why}. This can take a minute.`);
      const ok = runShell(s.shell, s.cmd, { env });
      refreshPath({ os: kind, env });
      const t = TOOLS.find((x) => x.id === s.id);
      s.done = ok && (t.bins.some((b) => onPath(b, { env })) || detectPresent({ os: kind, env })[s.id]);
      log(s.done ? `${n}: installed.` : `${n}: didn't finish. You can install it from ${t.url}`);
    }
  });

  if (!dryRun) persistPath({ os: kind, log });

  log('\nSign-ins');
  const signins = signIn ? signIns({ interactive, dryRun, log, env }) : [];
  if (!signIn) log('  Skipped (--no-sign-in).');

  let initDone = false;
  const root = repoRoot(cwd);
  if (initRepo && root) {
    log(`\nAdding the harness to ${root}`);
    init({ cwd: root, dryRun, log: (m) => log(`  ${m}`) });
    initDone = !dryRun;
  }

  // The code graph in Neo4j: start this repo's database and fill it. If Neo4j can't run here,
  // the harness keeps working on graph.json and says so in one line.
  const neoStep = steps.find((s) => s.id === 'neo4j');
  if (initDone && graph && neoStep && neoStep.done) {
    log('\nCode graph (Neo4j)');
    const up = await graphUp(root, { cfg: loadConfig(root), log: (m) => log(`  ${m}`) });
    if (up.ok) {
      const st = await syncAll(root, loadConfig(root), { client: up.client, reason: 'setup' });
      log(`  Code graph: ${st.files} files in Neo4j${st.partial ? ' so far (the rest syncs in the background as you work)' : ''}. See it with: ${lh(root || cwd)} dashboard`);
    }
    neoStep.running = up.ok;
    if (!up.ok) neoStep.note = up.line;
  }

  log('\nSummary');
  log(`${nodeOk ? 'ok  ' : 'FIX '} Node.js`);
  for (const s of steps) {
    const mark = s.done ? 'ok  ' : dryRun && s.action === 'install' ? 'todo' : s.optional ? '--  ' : 'FIX ';
    const hideFix = s.done || (dryRun && s.action === 'install');
    log(`${mark} ${s.name}${hideFix ? '' : `\n      -> ${s.note || `Install it from ${TOOLS.find((t) => t.id === s.id).url}`}`}`);
  }
  for (const r of signins) log(`${r.ok ? 'ok  ' : r.optional ? '--  ' : 'FIX '} ${r.what}${r.ok ? '' : `\n      -> ${r.fix}`}`);

  log('\nNext');
  if (initDone) log('  1. Open this folder in Claude Code (type "claude" here, or open it in the Claude app).');
  else if (root) log(`  1. Run: ${lh(root || cwd)} init   (inside ${root})`);
  else log(`  1. Open the folder of your project (a git repo) and run: ${lh(root || cwd)} init`);
  log(`  2. Tell it what to build: ${lh(root || cwd)} build "describe what you want"`);
  if (!dryRun && steps.some((s) => s.action === 'install')) log('  Open a new terminal window first, so it sees the new tools.');
  if (steps.some((s) => s.id === 'neo4j' && s.done && !s.running)) log(`  Neo4j: start this repo's code graph with: ${lh(root || cwd)} graph up`);
  log(`  See the live dashboard any time: ${lh(root || cwd)} dashboard`);

  const coreMissing = !nodeOk || steps.some((s) => !s.optional && !s.done);
  return { ok: dryRun ? true : !coreMissing, steps, signins };
}
