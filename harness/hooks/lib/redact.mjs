// Masks secret-looking values before any text reaches Claude, a log or a lesson.
const PATTERNS = [
  /\b(gh[pousr]_[A-Za-z0-9]{20,})\b/g, // GitHub tokens
  /\b(github_pat_[A-Za-z0-9_]{20,})\b/g,
  /\b(xox[abposr]-[A-Za-z0-9-]{10,})\b/g, // Slack
  /\b(AKIA[0-9A-Z]{16})\b/g, // AWS access key id
  /\b(sk-[A-Za-z0-9_-]{20,})\b/g, // OpenAI / Anthropic style keys
  /\b(ATBB[A-Za-z0-9_-]{20,})\b/g, // Bitbucket app passwords
  /\b(ATATT[A-Za-z0-9_=-]{20,})\b/g, // Atlassian API tokens
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /\b(eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/g // JWT
];

const KV = /\b([A-Za-z0-9_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|PRIVATE_KEY|ACCESS_KEY|AUTH)[A-Za-z0-9_]*)(\s*[=:]\s*)(["']?)([^\s"']{4,})\3/gi;
const BEARER = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/g;
const URL_CREDS = /(\b[a-z][a-z0-9+.-]*:\/\/)([^\s:@/]+):([^\s@/]+)@/gi;

export function redact(text) {
  if (!text) return text;
  let out = String(text);
  for (const re of PATTERNS) out = out.replace(re, '[REDACTED]');
  out = out.replace(BEARER, (_m, kind) => `${kind} [REDACTED]`);
  out = out.replace(KV, (m, k, sep, q, v) => (v === '[REDACTED]' ? m : `${k}${sep}${q}[REDACTED]${q}`));
  out = out.replace(URL_CREDS, (_m, scheme) => `${scheme}[REDACTED]@`);
  return out;
}
