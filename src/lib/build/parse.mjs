// Reading a structured answer out of a Claude session: the engine's structured output when it has
// one, else the last JSON object in the reply (a ```json block first, then any balanced {...}).

/** Every balanced top-level {...} in text, in order. Strings are respected. */
function objectsIn(text) {
  const out = [];
  let depth = 0;
  let start = -1;
  let inStr = false;
  let esc = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"' && depth > 0) inStr = true;
    else if (ch === '{') {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === '}' && depth > 0) {
      depth--;
      if (depth === 0 && start >= 0) {
        out.push(text.slice(start, i + 1));
        start = -1;
      }
    }
  }
  return out;
}

function tryParse(s) {
  try {
    const v = JSON.parse(s);
    return v && typeof v === 'object' ? v : null;
  } catch {
    return null;
  }
}

/**
 * The JSON answer of a session. `want` (optional) is a key the object must have, so a stray
 * object in the reply is not mistaken for the answer.
 */
export function extractJson(text, want) {
  const t = String(text || '');
  const ok = (v) => v && (!want || Object.prototype.hasOwnProperty.call(v, want));
  const fences = [...t.matchAll(/```(?:json)?\s*\n([\s\S]*?)\n```/g)].map((m) => m[1]).reverse();
  for (const f of fences) {
    const v = tryParse(f.trim());
    if (ok(v)) return v;
  }
  const whole = tryParse(t.trim());
  if (ok(whole)) return whole;
  for (const o of objectsIn(t).reverse()) {
    const v = tryParse(o);
    if (ok(v)) return v;
  }
  return null;
}

/** The answer from a session result: structured output first, then the reply text. */
export function answerOf(session, want) {
  const s = session && session.structured;
  if (s && typeof s === 'object' && (!want || want in s)) return s;
  if (typeof s === 'string') {
    const v = extractJson(s, want);
    if (v) return v;
  }
  return extractJson(session && session.text, want);
}

/** "BLOCKED: reason" on the last lines of a builder's reply. */
export function blockedClaim(text) {
  const lines = String(text || '').trim().split(/\r?\n/).slice(-5).reverse();
  for (const l of lines) {
    const m = l.trim().replace(/^[*_`>\s-]+/, '').match(/^BLOCKED\s*:\s*(.+)$/i);
    if (m) return m[1].replace(/[*_`]+$/, '').trim().slice(0, 500);
  }
  return null;
}
