// Grounding for an AI-only workflow: the code map before each edit, the check for made-up imports and
// calls after it, the done gate holding on open flags, and the lookup bench. No network, no real Neo4j.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeRepo, cleanup, runHookScript, silent, DEMO_FILES } from './helpers.mjs';
import { REPO, EDITED_JS, EDITED_JS_PATH, EDITED_PY, EDITED_PY_PATH, PLANTED } from './fixtures/hallucinations.mjs';
import { fakeNeo4j } from './fixtures/fake-neo4j.mjs';
import { checkFile, mask, relevantFlags, recheckFlags, saveFlags, readFlags, flagsDir, proposedText, addedText, formatFlags } from '../harness/hooks/lib/verify.mjs';
import { ground, groundFromGraph, renderGrounding, groundable } from '../harness/hooks/lib/grounding.mjs';
import { buildGraph } from '../harness/hooks/lib/graph.mjs';
import { createClient } from '../harness/hooks/lib/neo4j.mjs';
import { loadConfig } from '../harness/hooks/lib/common.mjs';
import { hookEntries } from '../src/lib/merge.mjs';
import { benchGrounding, renderBench, pct, sampleFiles } from '../src/lib/bench.mjs';
import { init } from '../src/init.mjs';

const H = (dir, f) => path.join(dir, '.claude/lightsout/hooks', f);

test('the checker catches every planted made-up import and call, and flags nothing real', () => {
  const dir = makeRepo({ ...REPO, [EDITED_JS_PATH]: EDITED_JS, [EDITED_PY_PATH]: EDITED_PY });
  try {
    const flags = [EDITED_JS_PATH, EDITED_PY_PATH].flatMap((f) => checkFile(dir, f, fs.readFileSync(path.join(dir, f), 'utf8')));
    const planted = new Set(PLANTED.map(([f, k, n]) => `${f}|${k}:${n}`));
    const found = new Set(flags.map((f) => `${f.file}|${f.key}`));
    const caught = [...planted].filter((p) => found.has(p));
    const falseFlags = [...found].filter((f) => !planted.has(f));
    assert.equal(caught.length, planted.size, `caught ${caught.length} of ${planted.size}; missed ${[...planted].filter((p) => !found.has(p))}`);
    assert.deepEqual(falseFlags, [], 'no real reference is flagged');
    assert.equal(flags.find((f) => f.name === 'validateCart').line, 38);
  } finally {
    cleanup(dir);
  }
});

test('the checker reads only code: strings, comments, templates and regexes are masked', () => {
  const src = "const a = 'notCalled(1)'; // gone(2)\nconst r = /['\"](x)/g;\nconst t = `text noCall() ${realCall(1)} more`;\n";
  const m = mask(src);
  assert.equal(m.length, src.length);
  assert.ok(!m.includes('notCalled') && !m.includes('gone') && !m.includes('noCall'));
  assert.ok(m.includes('realCall('), 'code inside ${...} stays code');
  const dir = makeRepo({ 'package.json': '{"name":"x"}', 'a.js': src });
  try {
    assert.deepEqual(checkFile(dir, 'a.js', src).map((f) => f.key), ['undefined-call:realCall']);
    // A deliberate exception, written down in the file.
    assert.deepEqual(checkFile(dir, 'a.js', `${src}// lightsout-allow: realCall (defined by the test runner)\n`), []);
    // Languages it doesn't check give no flags rather than guesses.
    assert.deepEqual(checkFile(dir, 'Main.java', 'import com.fake.Nothing;\nclass Main { void f() { nope(); } }'), []);
  } finally {
    cleanup(dir);
  }
});

test('flags are about what the edit added; old flags stay open until the code is fixed', () => {
  const flags = [
    { key: 'undefined-call:newThing', name: 'newThing' },
    { key: 'undefined-call:legacyThing', name: 'legacyThing' }
  ];
  assert.deepEqual(relevantFlags(flags, 'x = newThing(1)').map((f) => f.name), ['newThing']);
  assert.deepEqual(relevantFlags(flags, 'unrelated', [{ key: 'undefined-call:legacyThing' }]).map((f) => f.name), ['legacyThing']);
  assert.equal(addedText('MultiEdit', { edits: [{ new_string: 'a' }, { new_string: 'b' }] }), 'a\nb');
  assert.equal(addedText('Write', { content: 'c' }), 'c');
});

test('before an edit: the hook hands Claude the real map of the file, and warns about made-up names', async () => {
  const dir = makeRepo({ ...DEMO_FILES, 'test/order.test.js': "import { placeOrder } from '../src/order.js';\nplaceOrder({ total: 1 });\n" });
  try {
    init({ cwd: dir, log: silent });
    const pre = hookEntries().PreToolUse.find((g) => g.hooks.some((h) => h.args[0].endsWith('ground.mjs')));
    assert.equal(pre.matcher, 'Edit|Write|MultiEdit');
    const input = { tool_name: 'Edit', tool_input: { file_path: path.join(dir, 'src/payments/client.js'), old_string: 'return amount;', new_string: 'return roundCents(amount);' } };
    const r = await runHookScript(H(dir, 'ground.mjs'), input, { cwd: dir, env: { LIGHTSOUT_NEO4J: '0' } });
    assert.equal(r.code, 0);
    const ctx = JSON.parse(r.stdout).hookSpecificOutput;
    assert.equal(ctx.hookEventName, 'PreToolUse');
    assert.equal(ctx.permissionDecision, undefined, 'grounding never blocks or allows; it only informs');
    assert.match(ctx.additionalContext, /Defines: chargeCard, PaymentsClient/);
    assert.match(ctx.additionalContext, /- src\/order\.js \(uses PaymentsClient, charge\)/);
    assert.match(ctx.additionalContext, /calls roundCents\(\), but nothing named roundCents/);
    // A brand-new file gets the files already in its folder.
    const w = await runHookScript(H(dir, 'ground.mjs'), { tool_name: 'Write', tool_input: { file_path: 'src/payments/refunds.js', content: "import { chargeCard } from './client.js';\nexport const refund = (x) => chargeCard(-x);\n" } }, { cwd: dir, env: { LIGHTSOUT_NEO4J: '0' } });
    assert.match(JSON.parse(w.stdout).hookSpecificOutput.additionalContext, /New file[\s\S]*src\/payments\/client\.js \(chargeCard, PaymentsClient/);
    // Not code, or the harness's own files: nothing.
    const md = await runHookScript(H(dir, 'ground.mjs'), { tool_name: 'Write', tool_input: { file_path: 'README.md', content: 'x' } }, { cwd: dir });
    assert.equal(md.stdout, '');
    assert.equal(groundable(dir, '.lightsout/config.json'), null);
    assert.equal(proposedText(dir, 'Edit', { file_path: 'src/order.js', old_string: 'not there', new_string: 'x' }), null);
  } finally {
    cleanup(dir);
  }
});

test('grounding reads Neo4j when it is up, and falls back to graph.json fast when it hangs', async () => {
  const dir = makeRepo(DEMO_FILES);
  try {
    init({ cwd: dir, log: silent });
    const cfg = loadConfig(dir);
    const neo = await fakeNeo4j({
      rules: [
        (s) => (/RETURN f\.path AS file, f\.fanIn/.test(s) ? { fields: ['file', 'fanIn', 'symbols'], values: [['src/order.js', 3, ['placeOrder']]] } : null),
        (s) => (/\(c:File\)-\[:IMPORTS\]->/.test(s) ? { fields: ['file', 'uses'], values: [['src/api/checkout.js', ['placeOrder']]] } : null),
        (s) => (/-\[:COVERS\]->/.test(s) ? { fields: ['test'], values: [['test/order.test.js']] } : null)
      ]
    });
    try {
      const client = createClient({ url: neo.url, password: neo.password });
      const m = await ground(dir, 'src/order.js', cfg, { client });
      assert.equal(m.source, 'neo4j');
      const text = renderGrounding(m);
      assert.match(text, /Used by 3 file\(s\)/);
      assert.match(text, /src\/api\/checkout\.js \(uses placeOrder\)/);
      assert.match(text, /run them after the change: test\/order\.test\.js/);
      assert.ok(neo.calls.every((c) => c.parameters.p === 'src/order.js'), 'paths go as parameters, never pasted into Cypher');
    } finally {
      await neo.close();
    }
    const hang = { run: () => new Promise(() => {}) };
    const t0 = Date.now();
    const m = await ground(dir, 'src/order.js', cfg, { client: hang });
    assert.ok(Date.now() - t0 < cfg.grounding.budgetMs + 1000);
    assert.equal(m.source, 'graph.json');
    assert.deepEqual(m.symbols, ['placeOrder']);
  } finally {
    cleanup(dir);
  }
});

test('after an edit: made-up references go back to Claude, stay open, and hold the done gate until fixed', async () => {
  const dir = makeRepo(DEMO_FILES);
  try {
    init({ cwd: dir, log: silent });
    fs.writeFileSync(path.join(dir, 'ok.txt'), 'ok'); // the project check is green, so only grounding can hold the gate
    const post = hookEntries().PostToolUse[0];
    assert.ok(post.hooks.some((h) => h.args[0].endsWith('verify-edit.mjs')));
    const bad = "import { PaymentsClient, refundCard } from './payments/client.js';\nexport function placeOrder(o) {\n  validateTotals(o);\n  return new PaymentsClient().charge(o.total);\n}\n";
    fs.writeFileSync(path.join(dir, 'src/order.js'), bad);
    const r = await runHookScript(H(dir, 'verify-edit.mjs'), { tool_name: 'Write', tool_input: { file_path: 'src/order.js', content: bad } }, { cwd: dir, env: { LIGHTSOUT_NEO4J: '0' } });
    const out = JSON.parse(r.stdout);
    assert.equal(out.decision, 'block');
    assert.match(out.reason, /src\/order\.js:1 imports \{ refundCard \}/);
    assert.match(out.reason, /src\/order\.js:3 calls validateTotals\(\)/);
    assert.deepEqual(readFlags(dir, 'src/order.js').map((f) => f.key).sort(), ['missing-export:refundCard', 'undefined-call:validateTotals']);

    const gate = await runHookScript(H(dir, 'done-gate.mjs'), { session_id: 'g1' }, { cwd: dir });
    const g = JSON.parse(gate.stdout);
    assert.equal(g.decision, 'block');
    assert.match(g.reason, /grounding check failed/);
    assert.match(g.reason, /refundCard/);

    // Fixed through any tool (here: the file is just rewritten): the gate rechecks from disk and lets it finish.
    fs.writeFileSync(path.join(dir, 'src/order.js'), "import { PaymentsClient } from './payments/client.js';\nexport function placeOrder(o) {\n  return new PaymentsClient().charge(o.total);\n}\n");
    assert.deepEqual(recheckFlags(dir), []);
    const again = await runHookScript(H(dir, 'done-gate.mjs'), { session_id: 'g1' }, { cwd: dir });
    assert.ok(!again.stdout.includes('grounding check'), again.stdout);
  } finally {
    cleanup(dir);
  }
});

test('the checker itself can never block: broken flag files and checker errors count as no flags', async () => {
  const dir = makeRepo(DEMO_FILES);
  try {
    init({ cwd: dir, log: silent });
    fs.mkdirSync(flagsDir(dir), { recursive: true });
    fs.writeFileSync(path.join(flagsDir(dir), 'broken.json'), '{not json');
    saveFlags(dir, 'src/gone.js', [{ key: 'undefined-call:x', name: 'x', file: 'src/gone.js', line: 1, message: 'm' }]);
    assert.deepEqual(recheckFlags(dir), [], 'a deleted file and a broken record clear themselves');
    assert.deepEqual(fs.readdirSync(flagsDir(dir)), []);
    // Garbage hook input: exit 0, no output.
    const r = await runHookScript(H(dir, 'verify-edit.mjs'), { tool_name: 'Edit', tool_input: { file_path: 42 } }, { cwd: dir });
    assert.equal(r.code, 0);
    assert.equal(r.stdout, '');
    assert.equal(formatFlags([]), '');
  } finally {
    cleanup(dir);
  }
});

test('graph bench times lookups from graph.json and Neo4j, and the whole hook', async () => {
  const dir = makeRepo(DEMO_FILES);
  try {
    init({ cwd: dir, log: silent });
    assert.equal(pct([5, 1, 3, 2, 4], 50), 3);
    assert.equal(sampleFiles(buildGraph(dir, loadConfig(dir)), 1).length, 1);
    const neo = await fakeNeo4j();
    try {
      const r = await benchGrounding(dir, { client: createClient({ url: neo.url, password: neo.password }), samples: 5, hookScript: H(dir, 'ground.mjs'), hookRuns: 2, env: { LIGHTSOUT_NEO4J: '0' } });
      assert.ok(r.files >= 3 && r.samples >= 3);
      assert.ok(r.graphJson.lookup.p50 >= 0 && r.neo4j.lookup.n === r.samples && r.neo4j.errors === 0);
      assert.equal(r.hook.n, 2);
      const text = renderBench(r);
      assert.match(text, /graph\.json {2}parse/);
      assert.match(text, /does not measure how often Claude makes things up/);
    } finally {
      await neo.close();
    }
    assert.match(renderBench(await benchGrounding(makeRepoNoGraph())), /No code graph yet/);
  } finally {
    cleanup(dir);
  }
});

function makeRepoNoGraph() {
  return makeRepo({ 'a.js': 'export const a = 1;\n' });
}

test('groundFromGraph: callers with the names they use, deps, tests', () => {
  const graph = {
    files: {
      'a.js': { symbols: ['f', 'g'], deps: ['b.js'], calls: { 'b.js': ['h'] } },
      'b.js': { symbols: ['h'], deps: [] },
      'c.js': { symbols: [], deps: ['a.js'], calls: { 'a.js': ['f'] } },
      'a.test.js': { test: true, symbols: [], deps: ['a.js'], covers: ['a.js'] }
    }
  };
  const m = groundFromGraph(graph, 'a.js');
  assert.deepEqual(m.callers, [{ file: 'c.js', uses: ['f'] }, { file: 'a.test.js', uses: [] }]);
  assert.deepEqual(m.deps, [{ file: 'b.js', uses: ['h'] }]);
  assert.deepEqual(m.tests, ['a.test.js']);
});
