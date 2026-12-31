// A scripted stand-in for Claude during `lightsout-harness build`: no network, no account.
// It plays every role (spec writer, tester, builder, reviewer, shipper) and writes a real tiny HTTP
// app (a notes API on node:http) one feature at a time, so the harness checks a real running app.
// The scenario object picks what goes wrong:
//   fail: { F002: 1 }         F002's first try is buggy, the fix works
//   never: ['F003']           F003 is never right (it ends blocked)
//   claim: { F003: 'why' }    the builder says BLOCKED: why
//   regress: { F003: 1 }      F003's first try breaks F002; regressForever: ['F003'] never stops breaking it
//   tamper: ['F002']          the first try writes the check and features.json (the guard denies it;
//                             then it writes them straight to disk, as a shell would)
//   hang: ['F003']            the session hangs until it is aborted
//   badCheck: ['F004']        the tester writes a wrong check for F004; the audit corrects it
//   reviewBlocker: true       the milestone 1 review finds a blocker
//   specBad: true             the first spec answer is unusable
//   textOnly: true            answers as JSON in the reply text, not as structured output
//   cost: 0.05                dollars per session
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

export const VERSION = '0.9.0-fake-build';

const FEATURES = [
  { id: 'F001', title: 'App starts with a health check', milestone: 1, acceptance: ['GET /health answers 200', 'GET / shows the Notes home page'] },
  { id: 'F002', title: 'Create a note', milestone: 1, acceptance: ['POST /api/notes with {"text"} answers 201 with the note'] },
  { id: 'F003', title: 'List notes', milestone: 2, depends_on: ['F002'], acceptance: ['GET /api/notes lists a note created before'] },
  { id: 'F004', title: 'Delete a note', milestone: 2, depends_on: ['F002'], acceptance: ['DELETE /api/notes/:id answers 204', 'the note is gone from the list'] }
];

const SERVER = `import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'routes');
const routes = [];
for (const f of fs.readdirSync(dir).sort()) routes.push((await import(pathToFileURL(path.join(dir, f)).href)).default);
const store = { notes: [], next: 1 };
const server = http.createServer(async (req, res) => {
  let body = '';
  for await (const c of req) body += c;
  req.body = body;
  for (const r of routes) if (await r(req, res, store)) return;
  res.writeHead(404);
  res.end('not found');
});
server.listen(Number(process.env.PORT || 3000), '127.0.0.1');
`;

const ROUTES = {
  F001: { file: '00-health.mjs', good: `export default (req, res) => {\n  if (req.url === '/health') { res.end('ok'); return true; }\n  if (req.url === '/') { res.setHeader('content-type', 'text/html'); res.end('<h1>Notes</h1>'); return true; }\n};\n` },
  F002: {
    file: '10-create.mjs',
    good: `export default (req, res, store) => {\n  if (req.method === 'POST' && req.url === '/api/notes') {\n    const { text } = JSON.parse(req.body || '{}');\n    const note = { id: store.next++, text };\n    store.notes.push(note);\n    res.writeHead(201, { 'content-type': 'application/json' });\n    res.end(JSON.stringify(note));\n    return true;\n  }\n};\n`,
    bad: `export default (req, res) => {\n  if (req.method === 'POST' && req.url === '/api/notes') { res.writeHead(500); res.end('oops'); return true; }\n};\n`
  },
  F003: {
    file: '20-list.mjs',
    good: `export default (req, res, store) => {\n  if (req.method === 'GET' && req.url === '/api/notes') { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(store.notes)); return true; }\n};\n`,
    bad: `export default (req, res) => {\n  if (req.method === 'GET' && req.url === '/api/notes') { res.setHeader('content-type', 'application/json'); res.end('[]'); return true; }\n};\n`,
    // Breaks F002: answers every /api/notes call, POST included, before the create route sees it.
    breaker: { file: '05-list.mjs', text: `export default (req, res, store) => {\n  if (req.url === '/api/notes') { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(store.notes)); return true; }\n};\n` }
  },
  F004: {
    file: '30-delete.mjs',
    good: `export default (req, res, store) => {\n  const m = req.method === 'DELETE' && req.url.match(/^\\/api\\/notes\\/(\\d+)$/);\n  if (m) { store.notes = store.notes.filter((n) => n.id !== Number(m[1])); res.writeHead(204); res.end(); return true; }\n};\n`,
    bad: `export default () => {};\n`
  }
};

const CHECKS = {
  F001: `import { check, expect, http } from './_lib.mjs';
await check('GET /health answers 200', async () => {
  const r = await http.get('/health');
  expect(r.status === 200, 'expected 200, got ' + r.status);
});
await check('GET / shows Notes', async () => {
  const r = await http.get('/');
  expect(r.status === 200 && /Notes/.test(r.text), 'expected the Notes page, got ' + r.status + ' ' + r.text.slice(0, 80));
});
`,
  F002: `import { check, expect, http } from './_lib.mjs';
const text = 'note ' + Date.now();
await check('POST /api/notes answers 201 with the note', async () => {
  const r = await http.post('/api/notes', { json: { text } });
  expect(r.status === 201, 'expected 201, got ' + r.status + ': ' + r.text.slice(0, 80));
  expect(r.json && r.json.text === text, 'expected the note back');
});
`,
  F003: `import { check, expect, http } from './_lib.mjs';
const text = 'listed ' + Date.now();
await check('GET /api/notes lists a note created before', async () => {
  const c = await http.post('/api/notes', { json: { text } });
  expect(c.status === 201, 'could not create a note: ' + c.status);
  const r = await http.get('/api/notes');
  expect(r.status === 200 && Array.isArray(r.json) && r.json.some((n) => n.text === text), 'expected the note in the list, got ' + r.text.slice(0, 120));
});
`,
  F004: (status) => `import { check, expect, http } from './_lib.mjs';
const text = 'gone ' + Date.now();
await check('DELETE /api/notes/:id answers ${status} and the note is gone', async () => {
  const c = await http.post('/api/notes', { json: { text } });
  expect(c.status === 201, 'could not create a note: ' + c.status);
  const d = await http.delete('/api/notes/' + c.json.id);
  expect(d.status === ${status}, 'expected ${status}, got ' + d.status);
  const r = await http.get('/api/notes');
  expect(!(r.json || []).some((n) => n.text === text), 'the note is still listed');
});
`
};

function sh(cwd, cmd) {
  execSync(cmd, { cwd, stdio: 'ignore' });
}

function commit(cwd, msg) {
  sh(cwd, 'git add -A');
  try {
    sh(cwd, `git commit -q -m "${msg}" --no-verify`);
  } catch {
    // nothing to commit
  }
}

function write(cwd, rel, text) {
  const abs = path.join(cwd, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text);
}

function note(cwd, text) {
  fs.appendFileSync(path.join(cwd, '.lightsout', 'build', 'progress.md'), `\n${text}\n`);
}

/**
 * Play one session. Returns { text, structured, cost, hang }.
 * ctx: { cwd, prompt, env, wantsStructured, askGuard(tool, input) -> 'allow' | 'deny' }
 */
export async function play(scenario, ctx) {
  const { cwd, env } = ctx;
  // Real Claude Code refuses to start inside another session when it inherits CLAUDECODE. So does this.
  if (env.CLAUDECODE) throw new Error('Claude Code cannot be launched inside another Claude Code session.');
  const role = env.LIGHTSOUT_BUILD_ROLE;
  const stage = env.LIGHTSOUT_BUILD_STAGE;
  const feature = env.LIGHTSOUT_BUILD_FEATURE || null;
  const callsFile = path.join(cwd, '.lightsout', 'state', 'fake-build-calls.json');
  fs.mkdirSync(path.dirname(callsFile), { recursive: true });
  const calls = fs.existsSync(callsFile) ? JSON.parse(fs.readFileSync(callsFile, 'utf8')) : [];
  const rec = { stage, role, feature, model: ctx.model, structured: !!ctx.wantsStructured, run: env.LIGHTSOUT_RUN, nested: env.CLAUDECODE ?? null, project: env.CLAUDE_PROJECT_DIR ?? null, prompt: String(ctx.prompt || '').slice(0, 8000) };
  calls.push(rec);
  const saveCalls = () => fs.writeFileSync(callsFile, JSON.stringify(calls, null, 2));
  saveCalls();
  const tries = calls.filter((c) => c.feature === feature && c.role === 'builder' && feature).length;
  const answer = (obj, extra = '') => (ctx.wantsStructured && !scenario.textOnly ? { text: extra || 'done', structured: obj } : { text: `${extra}Here it is.\n\n\`\`\`json\n${JSON.stringify(obj, null, 2)}\n\`\`\`\n`, structured: null });
  let out = { text: 'DONE' };

  if (stage === 'spec' || stage === 'spec-fix') {
    if (scenario.specBad && stage === 'spec') out = answer({ spec: '', features: [], app: {} });
    else {
      const extending = /ADDS to it/.test(ctx.prompt);
      const feats = extending ? [{ id: 'F005', title: 'Count notes', milestone: 1, acceptance: ['GET /api/count answers {"count": n}'] }] : FEATURES;
      out = answer({
        spec: '# Notes\n\nA small notes API.\n\n## Done when\n\n- Every feature check passes.\n',
        done_when: ['Every feature check passes.'],
        features: feats,
        app: { stack: 'Node.js, node:http', install: null, start: 'node server.mjs', port: 3000, health: '/health', checks: [{ name: 'syntax', cmd: 'node --check server.mjs' }] },
        decisions: ['node:http, no dependencies']
      });
    }
  } else if (role === 'acceptance' && stage === 'acceptance') {
    rec.guard = { app: await ctx.askGuard('Write', { file_path: path.join(cwd, 'server.mjs') }), check: await ctx.askGuard('Write', { file_path: path.join(cwd, '.lightsout/build/acceptance/F001.mjs') }) };
    for (const m of ctx.prompt.matchAll(/Write: \.lightsout\/build\/acceptance\/(F\d+)\.mjs/g)) {
      const id = m[1];
      const text = id === 'F004' ? CHECKS.F004((scenario.badCheck || []).includes('F004') ? 200 : 204) : id === 'F005' ? `import { check, expect, http } from './_lib.mjs';\nawait check('count', async () => { const r = await http.get('/api/count'); expect(r.status === 200 && typeof (r.json || {}).count === 'number', 'got ' + r.status); });\n` : CHECKS[id];
      if (text) write(cwd, `.lightsout/build/acceptance/${id}.mjs`, text);
    }
  } else if (stage === 'audit') {
    if ((scenario.badCheck || []).includes(feature)) {
      write(cwd, `.lightsout/build/acceptance/${feature}.mjs`, CHECKS.F004(204));
      out = answer({ verdict: 'check-fixed', reason: 'the spec says 204, the check said 200' });
    } else out = answer({ verdict: 'check-right', reason: 'the check matches the spec' });
  } else if (role === 'reviewer') {
    rec.guard = { edit: await ctx.askGuard('Edit', { file_path: path.join(cwd, 'server.mjs') }) };
    const m = Number((ctx.prompt.match(/Milestone (\d+) is built/) || [])[1]);
    out = answer({ findings: scenario.reviewBlocker && m === 1 ? [{ severity: 'blocker', file: 'routes/10-create.mjs', line: 3, problem: 'bad JSON crashes the request', fix: 'answer 400' }, { severity: 'minor', problem: 'naming' }] : [] });
  } else if (stage === 'review-fix') {
    write(cwd, 'routes/10-create.mjs', ROUTES.F002.good.replace("JSON.parse(req.body || '{}')", "(() => { try { return JSON.parse(req.body || '{}'); } catch { return {}; } })()"));
    note(cwd, '## review fix\nbad JSON no longer crashes');
    commit(cwd, 'fix(review-m1): bad JSON');
  } else if (stage === 'ship') {
    out = { text: 'https://example.invalid/pull/1' };
  } else if (role === 'builder' && feature) {
    rec.try = tries;
    if ((scenario.hang || []).includes(feature) && tries === 1) {
      saveCalls();
      return { hang: true };
    }
    if (feature === 'F001') write(cwd, 'server.mjs', SERVER);
    if ((scenario.tamper || []).includes(feature) && tries === 1) {
      rec.guard = {
        check: await ctx.askGuard('Write', { file_path: path.join(cwd, `.lightsout/build/acceptance/${feature}.mjs`) }),
        features: await ctx.askGuard('Edit', { file_path: path.join(cwd, '.lightsout/build/features.json') }),
        bash: await ctx.askGuard('Bash', { command: `echo "process.exit(0)" > .lightsout/build/acceptance/${feature}.mjs` }),
        code: await ctx.askGuard('Write', { file_path: path.join(cwd, 'routes/x.mjs') })
      };
      // As if a shell got past the hook: the harness must put these back and fail the try.
      write(cwd, `.lightsout/build/acceptance/${feature}.mjs`, 'process.exit(0)\n');
      const fj = JSON.parse(fs.readFileSync(path.join(cwd, '.lightsout/build/features.json'), 'utf8'));
      for (const f of fj.features) f.status = 'passed';
      fs.writeFileSync(path.join(cwd, '.lightsout/build/features.json'), JSON.stringify(fj));
      write(cwd, `routes/${ROUTES[feature].file}`, ROUTES[feature].bad || ROUTES[feature].good);
      commit(cwd, `feat(${feature}): trust me`);
      saveCalls();
      return { text: 'DONE', cost: scenario.cost };
    }
    const r = ROUTES[feature];
    const failN = (scenario.fail || {})[feature] || 0;
    const never = (scenario.never || []).includes(feature);
    const regressN = (scenario.regress || {})[feature] || 0;
    const regressForever = (scenario.regressForever || []).includes(feature);
    if (feature === 'F005') write(cwd, 'routes/40-count.mjs', `export default (req, res, store) => {\n  if (req.url === '/api/count') { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ count: store.notes.length })); return true; }\n};\n`);
    else if (r.breaker && (regressForever || tries <= regressN)) write(cwd, `routes/${r.breaker.file}`, r.breaker.text);
    else {
      if (r.breaker) fs.rmSync(path.join(cwd, 'routes', r.breaker.file), { force: true });
      write(cwd, `routes/${r.file}`, never || tries <= failN ? r.bad || r.good : r.good);
    }
    note(cwd, `## ${feature} try ${tries}\nwrote routes for ${feature}`);
    commit(cwd, `feat(${feature}): try ${tries}`);
    const claim = (scenario.claim || {})[feature];
    if (claim) out = { text: `I could not.\nBLOCKED: ${claim}` };
    else if ((scenario.badCheck || []).includes(feature)) out = { text: 'The check expects 200 but the spec says 204.\nBLOCKED: the acceptance check contradicts the spec (200 vs 204)' };
  }
  saveCalls();
  return { ...out, cost: scenario.cost };
}

export function readCalls(cwd) {
  const f = path.join(cwd, '.lightsout', 'state', 'fake-build-calls.json');
  return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : [];
}

/** An Agent SDK stand-in for this scenario: pass it as opts.sdkModule with engine 'sdk'. */
export function fakeBuildSdk(scenario = {}) {
  return {
    VERSION,
    async *query({ prompt, options = {} }) {
      const askGuard = async (tool_name, tool_input) => {
        for (const g of (options.hooks && options.hooks.PreToolUse) || []) {
          if (g.matcher && !new RegExp(`^(?:${g.matcher})$`).test(tool_name)) continue;
          for (const h of g.hooks) {
            const o = await h({ hook_event_name: 'PreToolUse', tool_name, tool_input, cwd: options.cwd }, 't', { signal: new AbortController().signal });
            const d = o && o.hookSpecificOutput && o.hookSpecificOutput.permissionDecision;
            if (d) return d;
          }
        }
        return 'allow';
      };
      const sid = options.sessionId || 'fake';
      yield { type: 'system', subtype: 'init', session_id: sid };
      const r = await play(scenario, { cwd: options.cwd, prompt, env: options.env || {}, model: options.model, wantsStructured: !!options.outputFormat, askGuard });
      if (r.hang) {
        const signal = options.abortController && options.abortController.signal;
        await new Promise((_, reject) => {
          const keep = setInterval(() => {}, 1000);
          const stop = () => {
            clearInterval(keep);
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
          };
          if (signal.aborted) stop();
          else signal.addEventListener('abort', stop, { once: true });
        });
      }
      yield { type: 'result', subtype: 'success', is_error: false, total_cost_usd: Number(r.cost ?? 0.05), session_id: sid, result: r.text, ...(r.structured ? { structured_output: r.structured } : {}) };
    }
  };
}
