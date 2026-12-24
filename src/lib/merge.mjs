// Merges lightsout's pieces into files people already own, without clobbering their content.

export const HOOK_MARKER = '/lightsout/hooks/';
export const BLOCK_START = '<!-- lightsout:start';
export const BLOCK_END = '<!-- lightsout:end -->';

export const SECRET_DENY_RULES = [
  'Read(./.env)',
  'Read(./**/.env)',
  'Read(./.env.local)',
  'Read(./.env.production)',
  'Read(./**/*.pem)',
  'Read(./**/id_rsa*)',
  'Read(./**/id_ed25519*)',
  'Read(./**/credentials.json)',
  'Read(./.lightsout/secrets/**)'
];

/** The hook entries init installs, in exec form so they run the same on macOS, Linux and Windows. */
export function hookEntries(prefix = '${CLAUDE_PROJECT_DIR}/.claude/lightsout/hooks') {
  const h = (file, timeout) => ({ type: 'command', command: 'node', args: [`${prefix}/${file}`], timeout });
  return {
    SessionStart: [{ hooks: [h('session-start.mjs', 60)] }],
    UserPromptSubmit: [{ hooks: [h('retrieve-context.mjs', 30)] }],
    PreToolUse: [
      { matcher: 'Read|Edit|Write|MultiEdit|NotebookEdit|Grep|Glob|Bash|PowerShell', hooks: [h('guard.mjs', 15)] },
      { matcher: 'Edit|Write|MultiEdit', hooks: [h('ground.mjs', 10)] }
    ],
    PostToolUse: [{ matcher: 'Edit|Write|MultiEdit|NotebookEdit', hooks: [h('graph-update.mjs', 10), h('verify-edit.mjs', 15)] }],
    Stop: [{ hooks: [h('done-gate.mjs', 1800)] }]
  };
}

function isOurs(group) {
  return (group.hooks || []).some((x) => [x.command, ...(x.args || [])].some((v) => String(v || '').includes(HOOK_MARKER)));
}

/** Add our hooks and deny rules to a settings object. Replaces earlier lightsout entries; keeps everything else. */
export function mergeSettings(settings, entries = hookEntries()) {
  const out = structuredClone(settings && typeof settings === 'object' ? settings : {});
  out.hooks = out.hooks && typeof out.hooks === 'object' ? out.hooks : {};
  for (const [event, groups] of Object.entries(entries)) {
    const kept = (Array.isArray(out.hooks[event]) ? out.hooks[event] : []).filter((g) => !isOurs(g));
    out.hooks[event] = [...kept, ...groups];
  }
  out.permissions = out.permissions && typeof out.permissions === 'object' ? out.permissions : {};
  const deny = Array.isArray(out.permissions.deny) ? out.permissions.deny : [];
  out.permissions.deny = [...deny, ...SECRET_DENY_RULES.filter((r) => !deny.includes(r))];
  return out;
}

/** Remove lightsout hooks from a settings object (used by tests and by `uninstall`). */
export function unmergeSettings(settings) {
  const out = structuredClone(settings || {});
  for (const event of Object.keys(out.hooks || {})) {
    out.hooks[event] = out.hooks[event].filter((g) => !isOurs(g));
    if (!out.hooks[event].length) delete out.hooks[event];
  }
  return out;
}

/** Insert or replace the managed block in CLAUDE.md. */
export function mergeClaudeMd(existing, block) {
  const text = existing || '';
  const start = text.indexOf(BLOCK_START);
  const end = text.indexOf(BLOCK_END);
  const clean = block.trim();
  if (start !== -1 && end !== -1 && end > start) {
    return text.slice(0, start) + clean + text.slice(end + BLOCK_END.length);
  }
  if (!text.trim()) return `# CLAUDE.md\n\n${clean}\n`;
  return `${text.replace(/\s*$/, '')}\n\n${clean}\n`;
}

export const GITIGNORE_LINES = ['.lightsout/state/', '.lightsout/runs/', '.lightsout/backups/', '.lightsout/graph.json', '.lightsout/secrets/'];

export function mergeGitignore(existing) {
  const text = existing || '';
  const have = new Set(text.split(/\r?\n/).map((l) => l.trim()));
  const missing = GITIGNORE_LINES.filter((l) => !have.has(l));
  if (!missing.length) return text;
  const head = text && !text.endsWith('\n') ? `${text}\n` : text;
  return `${head}${head ? '\n' : ''}# lightsout-harness working files\n${missing.join('\n')}\n`;
}
