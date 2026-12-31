// Decides whether a tool call is safe. Pure function so it is easy to test.
import { globMatch, DEFAULT_CONFIG } from './common.mjs';

function base(p) {
  return String(p || '').replace(/\\/g, '/').split('/').pop();
}

/** The harness keeps its own secrets (the Neo4j password) here. Agents never read them. */
export const SECRETS_FOLDER = '.lightsout/secrets';

function inSecretsFolder(p) {
  return String(p || '').replace(/\\/g, '/').includes(SECRETS_FOLDER);
}

export function isSecretFile(p, secrets = DEFAULT_CONFIG.secrets) {
  if (!p) return false;
  if (inSecretsFolder(p)) return true;
  const b = base(p);
  if ((secrets.allowGlobs || []).some((g) => globMatch(g, b))) return false;
  return (secrets.denyGlobs || []).some((g) => globMatch(g, b));
}

const SECRET_WORDS = /(?:^|[\s'"/=<(])(?:\.env(?!\.(?:example|sample|template|dist)\b)(?:\.[\w-]+)?|id_rsa\w*|id_ed25519\w*|[\w.-]+\.pem|[\w.-]+\.p12|[\w.-]+\.pfx|credentials\.json|\.npmrc|\.pypirc|\.netrc)(?=$|[\s'";|&)>])/;
const ENV_DUMP = /(?:^|[;&|]\s*)(?:printenv|env|export\s+-p|set|Get-ChildItem\s+env:|gci\s+env:|dir\s+env:)\s*(?:$|[;&|>])/i;
const FORCE_PUSH = /\bgit\s+push\b[^;&|]*(?:\s--force\b|\s-f\b|\s--force-with-lease\b|\s\+[\w/-]+)/;
const PROTECTED_BRANCH = /\b(?:main|master|trunk|develop|production|release)\b/;
const RM_ROOT = /\brm\s+-[a-z]*r[a-z]*f?[a-z]*\s+(?:--no-preserve-root\s+)?(?:\/|~|\$HOME|\*)(?:\s|$)/i;
const HARD_RESET_REMOTE = /\bgit\s+(?:reset\s+--hard\s+origin\/|clean\s+-[a-z]*f[a-z]*d[a-z]*x)/;
const SECRET_NAMES = /\$\{?(?:env:)?[A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|API_?KEY|PRIVATE_KEY)[A-Z0-9_]*\}?/;

function deny(reason) {
  return { decision: 'deny', reason };
}

// ---- lightsout-harness build: who may write what ----
// The builder builds and is graded; it can never touch the grade. The tester writes the checks and
// nothing else. The reviewer only reads. The harness also snapshots these files around every session
// and puts them back, so this hook is the first line, not the only one.
export const BUILD_DIR = '.lightsout/build';
const BUILD_LOCKED = [/(^|\/)\.lightsout\/build\/acceptance\//, /(^|\/)\.lightsout\/build\/(?:features|state|app)\.json$/];
const EDIT_TOOLS = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'];
const WRITE_CMD = /(?:\brm\b|\bmv\b|\bcp\b|\btee\b|\bsed\s+-[a-z]*i|\bperl\s+-[a-z]*i|\btruncate\b|\bdd\b|\bln\b|\bchmod\b|\btouch\b|\bunlink\b|writeFile|appendFile|rmSync|renameSync|copyFile|Set-Content|Add-Content|Out-File|Remove-Item|Move-Item|Copy-Item|New-Item|\bgit\s+(?:checkout|restore|rm|mv|stash|apply))/;
const REDIRECT = /\d?>>?\s*["']?([^\s;&|"'<>]+)/g;
const LOCKED_TARGET = /\.lightsout[\\/]+build[\\/]+(?:acceptance\b|features\.json|state\.json|app\.json)/;

/** Does a shell command write to a locked file? A write command that names one, or a redirect into one. */
function writesLocked(cmd, lockedRe) {
  for (const m of cmd.matchAll(REDIRECT)) if (lockedRe.test(m[1])) return true;
  return lockedRe.test(cmd) && WRITE_CMD.test(cmd);
}
const ACCEPTANCE_IN_CMD = /\.lightsout[\\/]+build[\\/]+acceptance\b/;

function normPath(p) {
  const posix = String(p || '').replace(/\\/g, '/');
  if (!posix) return '';
  const lead = posix.startsWith('/') ? '/' : '';
  const out = [];
  for (const part of posix.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return lead + out.join('/');
}

export function isBuildLocked(p) {
  const n = normPath(p);
  return BUILD_LOCKED.some((re) => re.test(n));
}

function inBuildDir(p, sub = '') {
  const n = normPath(p);
  return n.startsWith(`${BUILD_DIR}/${sub}`) || n.includes(`/${BUILD_DIR}/${sub}`);
}

/** The build-mode part of the guard. Returns a deny verdict or null. */
export function judgeBuild(tool, input, role, opts = {}) {
  const filePath = input.file_path || input.path || input.notebook_path || '';
  const cmd = tool === 'Bash' || tool === 'PowerShell' ? String(input.command || '') : '';
  const lockedMsg = 'lightsout build: the harness owns the acceptance checks, features.json (status, tries), state.json and app.json. Builders read them and never change them. If the check is wrong, end your reply with "BLOCKED: <why>".';
  if (role === 'builder') {
    if (EDIT_TOOLS.includes(tool) && isBuildLocked(filePath)) return deny(lockedMsg);
    if (cmd && writesLocked(cmd, LOCKED_TARGET)) return deny(lockedMsg);
    if (opts.hideAcceptance) {
      const hit = ['Read', 'Grep', 'Glob', 'NotebookRead'].includes(tool) && [filePath, input.pattern, input.glob].some((x) => x && inBuildDir(x, 'acceptance'));
      if (hit || (cmd && ACCEPTANCE_IN_CMD.test(cmd))) return deny('lightsout build: the acceptance checks are hidden from builders in this repo. Build to the steps in features.json.');
    }
  }
  if (role === 'acceptance' && EDIT_TOOLS.includes(tool) && !inBuildDir(filePath, 'acceptance/') && !normPath(filePath).endsWith(`${BUILD_DIR}/decisions.md`)) {
    return deny('lightsout build: the acceptance tester writes only checks in .lightsout/build/acceptance/ (and a line in decisions.md). It never writes app code.');
  }
  if (role === 'acceptance' && EDIT_TOOLS.includes(tool) && normPath(filePath).endsWith('acceptance/_lib.mjs')) {
    return deny('lightsout build: _lib.mjs belongs to the harness. Import from it; do not change it.');
  }
  if (role === 'acceptance' && cmd && writesLocked(cmd, /\.lightsout[\\/]+build[\\/]+(?:features|state|app)\.json/)) return deny(lockedMsg);
  if (role === 'spec' && EDIT_TOOLS.includes(tool) && (!inBuildDir(filePath) || isBuildLocked(filePath))) {
    return deny('lightsout build: the spec writer answers with the spec; it writes no code. Put notes in .lightsout/build/decisions.md.');
  }
  if (role === 'reviewer' && EDIT_TOOLS.includes(tool)) return deny('lightsout build: the reviewer only reads. Report findings; the builders fix them.');
  if (role === 'reviewer' && cmd && /\bgit\s+(?:commit|add|push|checkout|restore|reset|stash|apply|revert|merge|rebase)\b|\brm\s|\bmv\s|\bsed\s+-[a-z]*i/.test(cmd)) return deny('lightsout build: the reviewer only reads. Report findings; the builders fix them.');
  return null;
}

/**
 * @param {string} tool  tool_name from the hook input
 * @param {object} input tool_input from the hook input
 * @param {object} opts  { secrets, runMode, protect, baseBranch }
 */
export function judge(tool, input = {}, opts = {}) {
  const secrets = opts.secrets || DEFAULT_CONFIG.secrets;
  const protect = opts.protect || DEFAULT_CONFIG.protect;
  const filePath = input.file_path || input.path || input.notebook_path || '';

  if (['Read', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'NotebookRead'].includes(tool) && isSecretFile(filePath, secrets)) {
    return deny(`lightsout: ${base(filePath)} looks like a secrets file. Agents never read or write secrets; use the variable name, never the value.`);
  }
  if ((tool === 'Grep' || tool === 'Glob') && (isSecretFile(filePath, secrets) || isSecretFile(input.glob, secrets) || isSecretFile(input.pattern && tool === 'Glob' ? input.pattern : '', secrets))) {
    return deny('lightsout: searching secrets files is blocked.');
  }

  if (opts.buildRole) {
    const v = judgeBuild(tool, input, opts.buildRole, opts);
    if (v) return v;
  }

  if (opts.runMode && ['Edit', 'Write', 'MultiEdit'].includes(tool)) {
    const rel = String(filePath).replace(/\\/g, '/');
    if (protect.some((p) => (p.endsWith('/') ? rel.includes(`/${p}`) || rel.startsWith(p) : rel.endsWith(`/${p}`) || rel === p))) {
      return deny('lightsout: the factory cannot change its own checks, caps or hooks during a run. Fix the code, not the rules.');
    }
  }

  if (tool === 'Bash' || tool === 'PowerShell') {
    const cmd = String(input.command || '');
    if (inSecretsFolder(cmd) || /\bneo4j\.json\b/.test(cmd)) return deny('lightsout: .lightsout/secrets holds the harness passwords. Agents never read them. Neo4j is reached through the harness, never with the password.');
    if (SECRET_WORDS.test(cmd)) return deny('lightsout: that command touches a secrets file. Use the variable name, never the value.');
    if (SECRET_NAMES.test(cmd) && /\b(?:echo|printf|Write-(?:Host|Output)|cat|curl\s[^|]*-d)\b/i.test(cmd)) {
      return deny('lightsout: printing a secret variable is blocked.');
    }
    if (ENV_DUMP.test(cmd)) return deny('lightsout: dumping the whole environment can leak secrets. Read only the one variable you need, by name, without printing it.');
    if (FORCE_PUSH.test(cmd) && (PROTECTED_BRANCH.test(cmd) || (opts.baseBranch && cmd.includes(opts.baseBranch)) || !/\blightsout\//.test(cmd))) {
      return deny('lightsout: force-push is only allowed to lightsout/* branches.');
    }
    if (RM_ROOT.test(cmd)) return deny('lightsout: deleting the root, home or everything is blocked.');
    if (HARD_RESET_REMOTE.test(cmd) && opts.runMode) return deny('lightsout: hard resets and full cleans are blocked during a run. Make a new commit instead.');
  }
  return { decision: 'allow' };
}
