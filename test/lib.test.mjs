import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redact } from '../harness/hooks/lib/redact.mjs';
import { judge, isSecretFile } from '../harness/hooks/lib/guard.mjs';
import { globMatch, deepMerge, DEFAULT_CONFIG, estimateTokens } from '../harness/hooks/lib/common.mjs';
import { parseLessons, formatLesson, pruneLessons, relevantLessons, nextLessonId } from '../harness/hooks/lib/lessons.mjs';
import { countAddedSkips } from '../harness/hooks/lib/checks.mjs';
import { extractSymbols, extractImports } from '../harness/hooks/lib/graph.mjs';
import { promptWords } from '../harness/hooks/lib/context.mjs';
import { mergeSettings, unmergeSettings, mergeClaudeMd, mergeGitignore, hookEntries, SECRET_DENY_RULES } from '../src/lib/merge.mjs';
import { detectHost } from '../src/lib/detect.mjs';
import { scrubEnv, withoutNested, NESTED_SESSION_VARS } from '../src/lib/env.mjs';
import { buildSdkOptions } from '../src/lib/sdk-engine.mjs';
import { parseResult } from '../src/run.mjs';
import { parseArgs } from '../src/cli.mjs';

test('redact masks tokens, key=value secrets, bearer headers and URL passwords', () => {
  const s = redact('GH ghp_abcdefghijklmnopqrstuvwxyz0123 API_KEY=supersecretvalue Authorization: Bearer abc.def.ghijkl https://user:pa55word@host/x');
  assert.ok(!s.includes('ghp_abcdefghijklmnopqrstuvwxyz0123'));
  assert.ok(!s.includes('supersecretvalue'));
  assert.ok(!s.includes('abc.def.ghijkl'));
  assert.ok(!s.includes('pa55word'));
  assert.ok(s.includes('API_KEY=[REDACTED]'));
});

test('redact leaves normal text alone', () => {
  assert.equal(redact('npm test passed, 42 tests'), 'npm test passed, 42 tests');
});

test('secret files are recognized, examples are not', () => {
  for (const p of ['.env', '/a/b/.env.local', 'C:\\repo\\.env.production', 'deploy/key.pem', 'id_rsa', 'credentials.json']) assert.ok(isSecretFile(p), p);
  for (const p of ['.env.example', 'src/env.js', 'README.md', 'environment.ts']) assert.ok(!isSecretFile(p), p);
});

test('guard denies secrets, env dumps, force-push to main and root deletes', () => {
  const deny = (tool, input, opts) => assert.equal(judge(tool, input, opts).decision, 'deny', JSON.stringify(input));
  const allow = (tool, input, opts) => assert.equal(judge(tool, input, opts).decision, 'allow', JSON.stringify(input));
  deny('Read', { file_path: '/repo/.env' });
  deny('Edit', { file_path: '/repo/config/.env.local' });
  deny('Bash', { command: 'cat .env' });
  deny('Bash', { command: 'grep TOKEN .env.production | head' });
  deny('Bash', { command: 'printenv' });
  deny('Bash', { command: 'echo $GITHUB_TOKEN' });
  deny('Bash', { command: 'git push --force origin main' });
  deny('Bash', { command: 'git push -f' });
  deny('Bash', { command: 'rm -rf /' });
  deny('Bash', { command: 'rm -rf ~' });
  allow('Bash', { command: 'npm test' });
  allow('Bash', { command: 'cp .env.example .env.sample.bak' });
  allow('Bash', { command: 'set -e; npm run build' });
  allow('Bash', { command: 'env NODE_ENV=test node app.js' });
  allow('Bash', { command: 'git push --force-with-lease origin lightsout/20261218' });
  allow('Bash', { command: 'git push -u origin HEAD' });
  allow('Read', { file_path: '/repo/src/env.ts' });
});

test('guard protects the factory rules only during a run', () => {
  const input = { file_path: '/repo/.lightsout/config.json' };
  assert.equal(judge('Edit', input, { runMode: true }).decision, 'deny');
  assert.equal(judge('Edit', input, { runMode: false }).decision, 'allow');
  assert.equal(judge('Write', { file_path: '/repo/.claude/lightsout/hooks/guard.mjs' }, { runMode: true }).decision, 'deny');
  assert.equal(judge('Write', { file_path: '/repo/src/app.js' }, { runMode: true }).decision, 'allow');
});

test('globMatch handles * and ? and is case-insensitive', () => {
  assert.ok(globMatch('*.pem', 'Server.PEM'));
  assert.ok(globMatch('.env.*', '.env.local'));
  assert.ok(globMatch('id_rsa*', 'id_rsa.pub'));
  assert.ok(!globMatch('.env', '.env.local'));
});

test('deepMerge keeps defaults and replaces arrays', () => {
  const m = deepMerge(structuredClone(DEFAULT_CONFIG), { caps: { usd: 5 }, checks: [{ name: 'a', cmd: 'b' }] });
  assert.equal(m.caps.usd, 5);
  assert.equal(m.caps.minutes, 60);
  assert.equal(m.checks.length, 1);
});

const LESSONS = `# Lessons

## L-0001 · 2026-12-01 · tags: src/payments, checkout
- broke: retries sent duplicate charges
- fix: reuse the idempotency key
- rule: every retry path reuses the idempotency key
- evidence: commit abc123; check "test" red -> green
- status: verified
- hits: 2

## L-0002 · 2026-12-05 · tags: src/ui
- broke: button lost focus ring
- fix: restore outline
- rule: never remove focus outlines
- evidence: commit def456
- status: expired
- hits: 0

## L-0003 · 2026-12-10 · tags: src/payments
- broke: same bug again
- fix: same fix
- rule: Every retry path reuses the idempotency key
- evidence: commit 789abc
- status: verified
- hits: 1
`;

test('lessons parse, format and round-trip', () => {
  const ls = parseLessons(LESSONS);
  assert.equal(ls.length, 3);
  assert.deepEqual(ls[0].tags, ['src/payments', 'checkout']);
  assert.equal(ls[1].status, 'expired');
  assert.deepEqual(parseLessons(formatLesson(ls[0]))[0], ls[0]);
  assert.equal(nextLessonId(ls), 'L-0004');
});

test('lessons prune drops expired and merges duplicates', () => {
  const kept = pruneLessons(parseLessons(LESSONS));
  assert.equal(kept.length, 1);
  assert.equal(kept[0].hits, 3);
  assert.equal(kept[0].date, '2026-12-10');
});

test('relevant lessons follow the folders in play', () => {
  const ls = parseLessons(LESSONS);
  const hit = relevantLessons(ls, ['src/payments/client.js'], new Set(['retry']), 3);
  assert.ok(hit.length >= 1);
  assert.ok(hit.every((l) => l.status === 'verified'));
  assert.equal(relevantLessons(ls, ['docs/readme.md'], new Set(['typo']), 3).length, 0);
});

test('skip markers in added lines are counted', () => {
  const diff = ['+++ b/x.test.js', "+it.skip('a', () => {})", "+xit('b')", '+  @Disabled', "-it.skip('old')", '+@pytest.mark.skip', ' context'].join('\n');
  assert.equal(countAddedSkips(diff), 4);
  assert.equal(countAddedSkips('+const skip = 1'), 0);
});

test('symbols and imports are extracted for several languages', () => {
  assert.deepEqual(extractSymbols('js', 'export async function placeOrder() {}\nclass Cart {}\nconst total = (a) => a;').sort(), ['Cart', 'placeOrder', 'total']);
  assert.ok(extractSymbols('py', 'class Order:\n    def place(self):\n        pass').includes('place'));
  assert.ok(extractSymbols('java', 'public class OrderService {\n  public void placeOrder(Order o) {\n  }\n}').includes('OrderService'));
  assert.ok(extractSymbols('go', 'func (s *Svc) PlaceOrder() error {').includes('PlaceOrder'));
  assert.deepEqual(extractImports('js', "import { a } from './a.js';\nconst b = require('b');"), ['./a.js', 'b']);
  assert.ok(extractImports('java', 'import com.acme.payments.Client;').includes('com.acme.payments.Client'));
});

test('prompt words split camelCase and drop filler words', () => {
  const w = promptWords('Please add a retry to placeOrder in the checkout flow');
  assert.ok(w.has('placeorder'));
  assert.ok(w.has('place'));
  assert.ok(w.has('retry'));
  assert.ok(!w.has('the'));
});

test('settings merge adds hooks and deny rules, keeps the owner\'s settings, and is idempotent', () => {
  const mine = { model: 'opus', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo mine' }] }] }, permissions: { deny: ['Bash(rm *)'] } };
  const once = mergeSettings(mine);
  const twice = mergeSettings(once);
  assert.deepEqual(once, twice);
  assert.equal(once.model, 'opus');
  assert.equal(once.hooks.Stop.length, 2);
  assert.ok(once.permissions.deny.includes('Bash(rm *)'));
  for (const r of SECRET_DENY_RULES) assert.ok(once.permissions.deny.includes(r));
  for (const event of Object.keys(hookEntries())) assert.ok(once.hooks[event]);
  const removed = unmergeSettings(once);
  assert.equal(removed.hooks.Stop.length, 1);
  assert.equal(removed.hooks.SessionStart, undefined);
});

test('hooks use exec form so they run on Windows without a shell', () => {
  for (const groups of Object.values(hookEntries())) for (const g of groups) for (const h of g.hooks) {
    assert.equal(h.command, 'node');
    assert.ok(h.args[0].startsWith('${CLAUDE_PROJECT_DIR}/'));
  }
});

test('CLAUDE.md block is inserted once and replaced in place', () => {
  const block = '<!-- lightsout:start x -->\nA\n<!-- lightsout:end -->';
  const a = mergeClaudeMd('# Mine\n\nKeep me.\n', block);
  assert.ok(a.includes('Keep me.'));
  const b = mergeClaudeMd(a, block.replace('A', 'B'));
  assert.ok(b.includes('\nB\n'));
  assert.ok(!b.includes('\nA\n'));
  assert.equal(b.split('lightsout:start').length, 2);
});

test('gitignore lines are added once', () => {
  const a = mergeGitignore('node_modules\n');
  assert.ok(a.startsWith('node_modules\n'));
  assert.equal(mergeGitignore(a), a);
});

test('host detection covers GitHub, Bitbucket Cloud and Server', () => {
  assert.equal(detectHost('git@github.com:a/b.git'), 'github');
  assert.equal(detectHost('https://bitbucket.org/ws/repo.git'), 'bitbucket-cloud');
  assert.equal(detectHost('https://git.acme.com/scm/proj/repo.git'), 'bitbucket-server');
  assert.equal(detectHost('ssh://git@bitbucket.acme.local:7999/proj/repo.git'), 'bitbucket-server');
  assert.equal(detectHost('https://gitlab.com/a/b'), 'other');
  assert.equal(detectHost(''), 'other');
});

test('scrubEnv removes secret-looking variables but keeps Claude sign-in and pass-through ones', () => {
  const out = scrubEnv({ PATH: '/bin', HOME: '/h', ANTHROPIC_API_KEY: 'k', CLAUDE_CODE_OAUTH_TOKEN: 't', STRIPE_SECRET_KEY: 's', DB_PASSWORD: 'p', GH_TOKEN: 'g', AWS_SECRET_ACCESS_KEY: 'a' }, ['GH_TOKEN']);
  assert.deepEqual(Object.keys(out).sort(), ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'GH_TOKEN', 'HOME', 'PATH']);
  const bedrock = scrubEnv({ CLAUDE_CODE_USE_BEDROCK: '1', AWS_SECRET_ACCESS_KEY: 'a' });
  assert.ok(bedrock.AWS_SECRET_ACCESS_KEY);
});

test('child sessions never get the parent Claude Code session\'s own variables, so build starts from inside Claude Code', () => {
  const parent = { PATH: '/bin', CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDE_CODE_SESSION_ID: 's', CLAUDE_PROJECT_DIR: '/other', CLAUDE_PLUGIN_ROOT: '/p', CLAUDE_ENV_FILE: '/e', CLAUDE_CODE_OAUTH_TOKEN: 't', CLAUDE_CONFIG_DIR: '/c', CLAUDE_CODE_USE_BEDROCK: '0' };
  for (const env of [scrubEnv(parent), withoutNested(parent)]) {
    for (const k of NESTED_SESSION_VARS) assert.equal(env[k], undefined, k);
    // Sign-in and settings still reach Claude.
    assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, 't');
    assert.equal(env.CLAUDE_CONFIG_DIR, '/c');
    assert.equal(env.PATH, '/bin');
  }
  assert.ok(NESTED_SESSION_VARS.includes('CLAUDECODE'));
  const o = buildSdkOptions({ root: '/r', cfg: DEFAULT_CONFIG, model: 'opus', permissionMode: 'auto', settingsFile: 's.json', env: { CLAUDECODE: '1', PATH: '/bin' }, budgetUsd: 1 });
  assert.deepEqual(o.env, { PATH: '/bin' });
});

test('parseResult reads the JSON result, even with log lines around it', () => {
  assert.equal(parseResult('{"total_cost_usd":1.5,"session_id":"x"}').total_cost_usd, 1.5);
  assert.equal(parseResult('warming up\n{"type":"result","session_id":"y"}\n').session_id, 'y');
  assert.equal(parseResult('nope'), null);
  assert.equal(parseResult(''), null);
});

test('parseArgs handles commands, flags with values and --flag=value', () => {
  const p = parseArgs(['run', 'build', 'a', 'thing', '--usd', '5', '--minutes=30', '--allow-dirty']);
  assert.equal(p.cmd, 'run');
  assert.deepEqual(p.args, ['build', 'a', 'thing']);
  assert.equal(p.flags.usd, '5');
  assert.equal(p.flags.minutes, '30');
  assert.equal(p.flags['allow-dirty'], true);
});

test('token estimate is about four characters per token', () => {
  assert.equal(estimateTokens('abcd'.repeat(10)), 10);
});
