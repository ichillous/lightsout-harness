// The environment the factory's Claude process gets, on both engines (`claude -p` and the Agent SDK):
// secrets-looking variables are removed, except the ones Claude itself needs to sign in and the ones
// the config passes through for shipping, and so are the parent session's own variables, so a build
// can be started from inside Claude Code.
const SECRETISH = /(TOKEN|SECRET|PASSWORD|PASSWD|PASSPHRASE|API_?KEY|PRIVATE|CREDENTIAL|ACCESS_KEY|SESSION_KEY|AUTH)/i;
const ALWAYS_KEEP = /^(ANTHROPIC_|CLAUDE_|LIGHTSOUT_)/;

// Variables a running Claude Code session sets for itself and its tools. A child session that
// inherits them refuses to start ("cannot be launched inside another Claude Code session", from
// CLAUDECODE) or acts on the wrong session or folder, so they are dropped. Claude Code sets its own.
export const NESTED_SESSION_VARS = Object.freeze([
  'CLAUDECODE',
  'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_CODE_SESSION_ID',
  'CLAUDE_CODE_CHILD_SESSION',
  'CLAUDE_CODE_SSE_PORT',
  'CLAUDE_CODE_EXECPATH',
  'CLAUDE_PID',
  'CLAUDE_PROJECT_DIR',
  'CLAUDE_PLUGIN_ROOT',
  'CLAUDE_PLUGIN_DATA',
  'CLAUDE_ENV_FILE'
]);
const NESTED = new Set(NESTED_SESSION_VARS);

/** A copy of `env` without the parent session's own variables. Every engine runs Claude with this. */
export function withoutNested(env = process.env) {
  const out = {};
  for (const [k, v] of Object.entries(env || {})) if (v !== undefined && !NESTED.has(k)) out[k] = v;
  return out;
}

export function scrubEnv(env, passEnv = []) {
  const out = {};
  const bedrock = env.CLAUDE_CODE_USE_BEDROCK === '1' || env.CLAUDE_CODE_USE_BEDROCK === 'true';
  const vertex = env.CLAUDE_CODE_USE_VERTEX === '1' || env.CLAUDE_CODE_USE_VERTEX === 'true';
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined || NESTED.has(k)) continue;
    const keep =
      ALWAYS_KEEP.test(k) ||
      passEnv.includes(k) ||
      (bedrock && /^AWS_/.test(k)) ||
      (vertex && /^(GOOGLE_|CLOUD_ML_|GCLOUD_)/.test(k)) ||
      !SECRETISH.test(k);
    if (keep) out[k] = v;
  }
  return out;
}
