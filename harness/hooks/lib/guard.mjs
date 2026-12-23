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
