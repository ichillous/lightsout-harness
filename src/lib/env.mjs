// The environment the factory's Claude process gets: secrets-looking variables are removed,
// except the ones Claude itself needs to sign in and the ones the config passes through for shipping.
const SECRETISH = /(TOKEN|SECRET|PASSWORD|PASSWD|PASSPHRASE|API_?KEY|PRIVATE|CREDENTIAL|ACCESS_KEY|SESSION_KEY|AUTH)/i;
const ALWAYS_KEEP = /^(ANTHROPIC_|CLAUDE_|LIGHTSOUT_)/;

export function scrubEnv(env, passEnv = []) {
  const out = {};
  const bedrock = env.CLAUDE_CODE_USE_BEDROCK === '1' || env.CLAUDE_CODE_USE_BEDROCK === 'true';
  const vertex = env.CLAUDE_CODE_USE_VERTEX === '1' || env.CLAUDE_CODE_USE_VERTEX === 'true';
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) continue;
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
