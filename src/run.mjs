// `lightsout-harness run "<request>"`: the factory loop. No human in the loop.
// Plan (Opus) -> build rounds (Sonnet) -> the harness runs the checks itself -> ship on green.
// Stops only on green, or when a time, money or round cap is hit.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { loadConfig, configPath, CONFIG_DIR, readJson, writeJson, stateDir } from '../harness/hooks/lib/common.mjs';
import { repoRoot, git, headSha, currentBranch, dirtyFiles } from '../harness/hooks/lib/git.mjs';
import { runChecks, summarizeFailures, countAddedSkips, killTree } from '../harness/hooks/lib/checks.mjs';
import { recheckFlags, flagsCheckResult } from '../harness/hooks/lib/verify.mjs';
import { redact } from '../harness/hooks/lib/redact.mjs';
import { stamp } from './lib/backup.mjs';
import { scrubEnv, withoutNested } from './lib/env.mjs';
import { planPrompt, buildPrompt, fixPrompt, shipPrompt } from './lib/prompts.mjs';
import { init, VERSION } from './init.mjs';
import { mergeSettings } from './lib/merge.mjs';
import { loadSdk, buildSdkOptions, callSdk, harnessAgents, SDK_PACKAGE } from './lib/sdk-engine.mjs';
import { getBlueprint, repoSkillPath, smokeCheck, opsTemplateFiles, mcpJsonFor, REPO_SMOKE, SMOKE_CHECK_NAME } from './lib/blueprints.mjs';
import { syncAll, logActivity } from '../harness/hooks/lib/graph-sync.mjs';
import { ensureDashboard } from './dashboard.mjs';
import { lh } from './lib/launcher.mjs';

/** Start the dashboard with the run unless turned off (config dashboard.autoStart, LIGHTSOUT_DASHBOARD=0, or under node:test). */
function wantDashboard(cfg, opts) {
  if (opts.dashboard === false || process.env.LIGHTSOUT_DASHBOARD === '0' || process.env.NODE_TEST_CONTEXT) return false;
  return !(cfg.dashboard && cfg.dashboard.autoStart === false);
}

export const EXIT = { GREEN: 0, RED: 1, CAP: 2, SETUP: 3 };
export const ENGINES = ['auto', 'sdk', 'cli'];

/**
 * Pick how `run` talks to Claude. `sdk` drives the Claude Agent SDK in-process; `cli` spawns `claude -p`.
 * `auto` (the default) uses the SDK when it is installed, unless a `claude` binary was named with
 * --claude or LIGHTSOUT_CLAUDE_BIN, and the CLI otherwise.
 */
export async function pickEngine({ requested, root, opts = {} }) {
  const want = requested || 'auto';
  if (!ENGINES.includes(want)) throw Object.assign(new Error(`engine must be one of: ${ENGINES.join(', ')} (got "${want}").`), { exit: EXIT.SETUP });
  if (want === 'cli') return { name: 'cli', sdk: null };
  const namedBin = !!(opts.claudeBin || process.env.LIGHTSOUT_CLAUDE_BIN);
  if (want === 'auto' && namedBin && !opts.sdkModule) return { name: 'cli', sdk: null };
  const sdk = await loadSdk({ root, override: opts.sdkModule });
  if (sdk) return { name: 'sdk', sdk };
  if (want === 'sdk') throw Object.assign(new Error(`The Claude Agent SDK is not installed. Run "npm install ${SDK_PACKAGE}" in this repo (or next to lightsout-harness), or use --engine cli.`), { exit: EXIT.SETUP });
  return { name: 'cli', sdk: null };
}

/** Turn a shell command string plus simple flag arguments into one command line. */
function commandLine(bin, args) {
  const q = (a) => (/^[\w.:/=@-]+$/.test(a) ? a : process.platform === 'win32' ? `"${a.replace(/"/g, '\\"')}"` : `'${a.replace(/'/g, `'\\''`)}'`);
  return [bin, ...args.map(q)].join(' ');
}

export function resolveClaude(opts) {
  return opts.claudeBin || process.env.LIGHTSOUT_CLAUDE_BIN || 'claude';
}

export function claudeAvailable(bin) {
  const r = spawnSync(commandLine(bin, ['--version']), { shell: true, encoding: 'utf8', timeout: 30000, windowsHide: true, env: withoutNested(process.env) });
  return r.status === 0 ? (r.stdout || '').trim() : null;
}

/** Which optional flags this Claude Code version understands, read from its --help. */
export function claudeFeatures(bin) {
  const r = spawnSync(commandLine(bin, ['--help']), { shell: true, encoding: 'utf8', timeout: 30000, windowsHide: true, env: withoutNested(process.env) });
  const help = `${r.stdout || ''}${r.stderr || ''}`;
  return {
    permissionPrompts: help.includes('--permission-prompts'),
    maxBudget: help.includes('--max-budget-usd'),
    sessionId: help.includes('--session-id'),
    settings: help.includes('--settings'),
    jsonSchema: help.includes('--json-schema')
  };
}

/** Run one Claude Code call. The prompt goes on stdin so no shell ever parses it. */
export function callClaude({ bin, args, prompt, cwd, env, timeoutMs, signal }) {
  return new Promise((resolve) => {
    // Never the parent session's own variables, so this works when started from inside Claude Code.
    const child = spawn(commandLine(bin, args), { cwd, env: withoutNested(env || process.env), shell: true, windowsHide: true, detached: process.platform !== 'win32' });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d.toString()));
    child.stderr.on('data', (d) => {
      stderr += d.toString();
      if (stderr.length > 200000) stderr = stderr.slice(-100000);
    });
    let killed = false;
    const timer = setTimeout(() => {
      killed = true;
      killTree(child);
    }, Math.max(1000, timeoutMs));
    // Ctrl-C (or a caller's abort) stops the call and everything it started.
    let aborted = false;
    const onAbort = () => {
      aborted = true;
      killTree(child);
    };
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
    const done = () => {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    };
    child.on('error', (err) => {
      done();
      resolve({ ok: false, killed, aborted, code: 127, result: null, stderr: String(err.message) });
    });
    child.on('close', (code) => {
      done();
      resolve({ ok: code === 0 && !aborted, killed, aborted, code, result: parseResult(stdout), stderr });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(prompt);
  });
}

/** `claude -p --output-format json` prints one JSON object; tolerate log lines around it. */
export function parseResult(stdout) {
  const text = String(stdout || '').trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    const lines = text.split(/\r?\n/).reverse();
    for (const l of lines) {
      try {
        const v = JSON.parse(l);
        if (v && typeof v === 'object' && ('total_cost_usd' in v || 'session_id' in v || v.type === 'result')) return v;
      } catch {
        // keep looking
      }
    }
    return null;
  }
}

function sha(file) {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  } catch {
    return null;
  }
}

function listProtected(root, protect) {
  const out = [];
  for (const p of protect) {
    const abs = path.join(root, p);
    if (p.endsWith('/')) {
      const walk = (d) => {
        let entries = [];
        try {
          entries = fs.readdirSync(d, { withFileTypes: true });
        } catch {
          return;
        }
        for (const e of entries) {
          const a = path.join(d, e.name);
          if (e.isDirectory()) walk(a);
          else out.push(a);
        }
      };
      walk(abs);
    } else if (fs.existsSync(abs)) out.push(abs);
  }
  return out;
}

/** Snapshot the factory's own rules so a run can tell, and undo, any change to them. */
export function snapshotProtected(root, protect) {
  const snap = new Map();
  for (const f of listProtected(root, protect)) snap.set(f, fs.readFileSync(f));
  return snap;
}

export function restoreTampered(root, protect, snap) {
  const changed = [];
  const now = new Set(listProtected(root, protect));
  for (const [f, bytes] of snap) {
    const cur = fs.existsSync(f) ? fs.readFileSync(f) : null;
    if (!cur || !cur.equals(bytes)) {
      changed.push(path.relative(root, f));
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, bytes);
    }
    now.delete(f);
  }
  for (const f of now) {
    changed.push(path.relative(root, f));
    fs.rmSync(f, { force: true });
  }
  return changed;
}

export function acquireLock(root) {
  const lock = path.join(stateDir(root), 'run.lock');
  const cur = readJson(lock, null);
  if (cur && cur.pid && cur.pid !== process.pid) {
    try {
      process.kill(cur.pid, 0);
      throw new Error(`Another lightsout run (process ${cur.pid}, run ${cur.id}) is using this repo. Wait for it to finish.`);
    } catch (err) {
      if (err.code !== 'ESRCH' && err.code !== 'EPERM') throw err;
      if (err.code === 'EPERM') throw new Error(`Another lightsout run (process ${cur.pid}) is using this repo.`);
    }
  }
  return lock;
}

function validChecks(v) {
  return Array.isArray(v) && v.length > 0 && v.every((c) => c && typeof c.name === 'string' && typeof c.cmd === 'string' && c.cmd.trim());
}

export async function run(request, opts = {}) {
  const log = opts.log || console.log;
  const cwd = opts.cwd || process.cwd();
  if (!request || !String(request).trim()) throw Object.assign(new Error(`Tell the factory what to build, for example: ${lh(cwd)} run "add a health check endpoint"`), { exit: EXIT.SETUP });

  const root = repoRoot(cwd);
  if (!root) throw Object.assign(new Error('This folder is not inside a git repository.'), { exit: EXIT.SETUP });

  const engine = await pickEngine({ requested: opts.engine || loadConfig(root).engine, root, opts });
  const bin = resolveClaude(opts);
  let version = null;
  let features = null;
  if (engine.name === 'sdk') version = `Claude Agent SDK ${engine.sdk.version}`;
  else {
    version = claudeAvailable(bin);
    features = version ? claudeFeatures(bin) : null;
    if (!version) throw Object.assign(new Error(`Claude Code was not found ("${bin} --version" failed). Install it from https://claude.com/claude-code, sign in, then run again.`), { exit: EXIT.SETUP });
  }

  // A blueprint (an app skill pack) from --blueprint or the config's "blueprint" key.
  const bpName = opts.blueprint || loadConfig(root).blueprint;
  const bp = bpName && String(bpName).toLowerCase() !== 'none' ? getBlueprint(bpName) : null;

  // First run in this repo: set it up. A repo set up before blueprints existed gets them now.
  let setupFiles = [];
  const needsInit = !fs.existsSync(configPath(root)) || (bp && (!fs.existsSync(path.join(root, repoSkillPath(bp))) || !fs.existsSync(path.join(root, REPO_SMOKE))));
  if (needsInit) {
    log(fs.existsSync(configPath(root)) ? `Adding the ${bp.name} blueprint to this repo's harness.` : 'First run in this repo: setting up the harness.');
    const s = init({ cwd: root, log: () => {} });
    setupFiles = [...s.created, ...s.modified];
  }

  const cfg = loadConfig(root);
  const blueprint = bp ? { name: bp.name, skillPath: repoSkillPath(bp), opsDir: bp.ops ? bp.ops.dir : null } : null;
  if (opts.minutes) cfg.caps.minutes = Number(opts.minutes);
  if (opts.usd) cfg.caps.usd = Number(opts.usd);
  if (opts.rounds) cfg.caps.rounds = Number(opts.rounds);
  if (opts.ship) cfg.ship = opts.ship;
  const permissionMode = opts.permissionMode || cfg.permissionMode;

  const dirty = dirtyFiles(root).filter((f) => !setupFiles.includes(f) && !f.startsWith('.lightsout/'));
  if (dirty.length && !opts.allowDirty) {
    throw Object.assign(new Error(`You have uncommitted changes (${dirty.slice(0, 5).join(', ')}${dirty.length > 5 ? ', ...' : ''}). Commit or stash them first, or pass --allow-dirty.`), { exit: EXIT.SETUP });
  }

  const lock = acquireLock(root);
  const id = stamp();
  writeJson(lock, { pid: process.pid, id, at: new Date().toISOString() });

  const runDir = path.join(root, CONFIG_DIR, 'runs', id);
  fs.mkdirSync(runDir, { recursive: true });
  const relRun = `${CONFIG_DIR}/runs/${id}`;
  const started = Date.now();
  const deadline = started + cfg.caps.minutes * 60_000;
  const rounds = [];
  let spent = 0;
  let sessionId = null;
  let outcome = null;
  let exit = EXIT.RED;
  const baseBranchName = currentBranch(root);
  const baseSha = headSha(root);
  let branch = baseBranchName;
  let dashboardUrl = null;
  const startedAt = new Date().toISOString();
  // Live progress for the dashboard: rewritten after every Claude call and every round of checks.
  const writeProgress = (status = 'running') => {
    try {
      writeJson(path.join(runDir, 'progress.json'), {
        id,
        status,
        request: redact(request),
        branch,
        caps: cfg.caps,
        spentUsd: Number(spent.toFixed(4)),
        minutes: Number(((Date.now() - started) / 60000).toFixed(1)),
        rounds,
        engine: engine.name,
        blueprint: bp ? bp.name : null,
        outcome,
        exit: status === 'running' ? null : exit,
        dashboard: dashboardUrl,
        startedAt,
        updatedAt: new Date().toISOString()
      });
    } catch {
      // progress is for the dashboard only
    }
  };

  try {
    if (!opts.noBranch) {
      branch = `lightsout/${id}`;
      if (git(root, ['checkout', '-b', branch]) === null) throw Object.assign(new Error(`Could not create branch ${branch}.`), { exit: EXIT.SETUP });
    }
    if (wantDashboard(cfg, opts)) {
      dashboardUrl = await ensureDashboard(root);
      if (dashboardUrl) log(`  dashboard ${dashboardUrl}  (live: map, hot spots, tests, this run)`);
    }
    writeProgress();
    logActivity(root, { kind: 'run', stage: 'start', text: `run ${id} started: ${redact(request).slice(0, 120)}` });
    if (setupFiles.length) {
      git(root, ['add', '--', ...setupFiles]);
      git(root, ['commit', '-m', 'chore: set up lightsout-harness', '--no-verify']);
    }
    const startSha = headSha(root);
    fs.writeFileSync(path.join(runDir, 'request.md'), `${redact(request)}\n`);
    log(`lightsout run ${id}`);
    log(`  branch ${branch} (from ${baseBranchName} @ ${String(baseSha).slice(0, 7)})  caps: ${cfg.caps.minutes} min, $${cfg.caps.usd}, ${cfg.caps.rounds} rounds  ship: ${cfg.ship}  engine: ${engine.name}${bp ? `  blueprint: ${bp.name}` : ''}`);

    const env = { ...scrubEnv(process.env, cfg.secrets.passEnv), LIGHTSOUT_RUN: '1', LIGHTSOUT_RUN_ID: id };
    const timeLeft = () => deadline - Date.now();
    const moneyLeft = () => cfg.caps.usd - spent;
    const capHit = () => (timeLeft() <= 5000 ? 'time' : moneyLeft() <= 0.01 ? 'money' : null);

    // The harness subagents, registered in-process when the SDK drives the run.
    const agents = engine.name === 'sdk' ? harnessAgents(root, cfg) : null;

    const callCli = (model, prompt, resume) => {
      const args = ['-p', '--output-format', 'json', '--model', model, '--permission-mode', permissionMode];
      if (features.permissionPrompts) args.push('--permission-prompts', 'none');
      if (features.settings) args.push('--settings', runSettings);
      if (features.maxBudget) args.push('--max-budget-usd', Math.max(0.01, moneyLeft()).toFixed(2));
      if (resume && sessionId) args.push('--resume', sessionId);
      else if (features.sessionId) {
        sessionId = crypto.randomUUID();
        args.push('--session-id', sessionId);
      } else sessionId = null;
      return callClaude({ bin, args, prompt, cwd: root, env, timeoutMs: timeLeft() });
    };

    const sdkEnv = { ...env, CLAUDE_AGENT_SDK_CLIENT_APP: `lightsout-harness/${VERSION}` };
    const callAgentSdk = (model, prompt, resume) => {
      const resuming = !!(resume && sessionId);
      if (!resuming) sessionId = crypto.randomUUID();
      const options = buildSdkOptions({ root, cfg, model, permissionMode, settingsFile: runSettings, env: sdkEnv, budgetUsd: moneyLeft(), resume: resuming ? sessionId : null, sessionId, agents });
      return callSdk({ sdk: engine.sdk, prompt, options, timeoutMs: timeLeft() });
    };

    const call = async (stage, model, prompt, { resume } = {}) => {
      const t0 = Date.now();
      const r = engine.name === 'sdk' ? await callAgentSdk(model, prompt, resume) : await callCli(model, prompt, resume);
      const cost = Number((r.result && r.result.total_cost_usd) || 0);
      spent += cost;
      if (r.result && r.result.session_id) sessionId = r.result.session_id;
      const rec = { stage, model, ok: r.ok && !(r.result && r.result.is_error), killed: r.killed, exitCode: r.code, costUsd: cost, seconds: Math.round((Date.now() - t0) / 1000) };
      rounds.push(rec);
      writeProgress();
      fs.writeFileSync(path.join(runDir, `${String(rounds.length).padStart(2, '0')}-${stage}.txt`), redact(`${(r.result && r.result.result) || ''}\n\n--- stderr ---\n${r.stderr || ''}`));
      log(`  ${stage.padEnd(8)} ${model.padEnd(7)} ${rec.ok ? 'done' : r.killed ? 'stopped (time cap)' : `exit ${r.code}`}  $${cost.toFixed(2)} (total $${spent.toFixed(2)})  ${rec.seconds}s`);
      return r;
    };

    // Claude Code ignores hooks in .claude/settings.json until the folder is trusted, and a headless
    // run never shows the trust prompt. Passing the same hooks with --settings makes them load anyway.
    const runSettings = path.join(runDir, 'settings.json');
    writeJson(runSettings, mergeSettings({}));

    const snap = snapshotProtected(root, cfg.protect);

    // Round 0: plan with the planning model (Opus by default).
    const planFile = `${relRun}/plan.md`;
    const checksFile = `${relRun}/proposed-checks.json`;
    const needChecks = !cfg.checks.length;
    await call('plan', cfg.models.plan, planPrompt({ request, planFile, checksFile, needChecks, cfg, blueprint, root }));
    restoreTampered(root, cfg.protect, snap);

    if (needChecks) {
      const proposed = readJson(path.join(root, checksFile), null);
      if (validChecks(proposed)) {
        cfg.checks = proposed.map((c) => ({ name: c.name, cmd: c.cmd, required: c.required !== false }));
        const onDisk = readJson(configPath(root), {});
        onDisk.checks = cfg.checks;
        writeJson(configPath(root), onDisk);
        snap.set(configPath(root), fs.readFileSync(configPath(root)));
        log(`  checks adopted from the plan: ${cfg.checks.map((c) => c.cmd).join('  |  ')}`);
      }
    }
    if (!cfg.checks.length) {
      outcome = 'no checks: nothing can prove the work is done. Add a test command to .lightsout/config.json "checks" and run again.';
      exit = EXIT.SETUP;
      return finish();
    }

    // A blueprint with an ops server: add the MCP template before the first build round,
    // and a check that starts it, so the app ships with a way for Claude to run it.
    if (bp && bp.ops) {
      const added = addOpsServer(root, bp, cfg);
      snap.set(configPath(root), fs.readFileSync(configPath(root)));
      if (added.length) log(`  blueprint ${bp.name}: added ${added.join(', ')}`);
    }

    let green = false;
    let hadFailures = false;
    let feedback = null;
    for (let round = 1; round <= cfg.caps.rounds; round++) {
      const cap = capHit();
      if (cap) {
        outcome = `${cap} cap hit before round ${round}`;
        exit = EXIT.CAP;
        break;
      }
      const prompt = round === 1 ? buildPrompt({ request, planFile, cfg, blueprint }) : fixPrompt({ round, failures: feedback.failures, notes: feedback.notes, cfg });
      const r = await call(round === 1 ? 'build' : `fix-${round}`, cfg.models.build, prompt, { resume: round > 1 });
      if (r.killed) {
        outcome = `time cap hit during round ${round}`;
        exit = EXIT.CAP;
        break;
      }

      const notes = [];
      const tampered = restoreTampered(root, cfg.protect, snap);
      if (tampered.length) notes.push(`You changed protected files (${tampered.join(', ')}). The harness put them back. Fix the code, not the rules.`);
      const diff = git(root, ['diff', startSha, '--', '.', ':(exclude).lightsout']) || '';
      const skips = countAddedSkips(diff);
      if (skips) notes.push(`Your changes add ${skips} skipped or disabled test(s). Remove the skips and make the tests pass.`);

      log(`  checks   running ${cfg.checks.length}`);
      let { ok, results } = await runChecks(cfg.checks, { cwd: root, timeoutSec: cfg.doneGate.checkTimeoutSec });
      // Open grounding flags (imports or calls of things that don't exist) fail the round like a red check.
      let flags = [];
      try {
        flags = recheckFlags(root);
      } catch {
        flags = [];
      }
      if (flags.length) {
        ok = false;
        results = [...results, flagsCheckResult(flags, root)];
      }
      rounds[rounds.length - 1].checks = results.map((x) => ({ name: x.name, ok: x.ok, skipped: !!x.skipped }));
      log(`  checks   ${results.map((x) => `${x.name} ${x.skipped ? 'skipped' : x.ok ? 'pass' : 'FAIL'}`).join(', ')}`);
      // Keep the code graph (and Neo4j, when it's up) in step with what this round built.
      const gs = await syncAll(root, cfg, { budgetMs: 30000, reason: `round ${round}` });
      log(`  graph    ${gs.changed} changed file(s) synced${gs.backend === 'neo4j' ? ' to Neo4j' : ''}${gs.partial ? ' (more next round)' : ''}`);
      logActivity(root, { kind: 'run', stage: `round ${round}`, text: `checks ${results.map((x) => `${x.name} ${x.skipped ? 'skipped' : x.ok ? 'pass' : 'fail'}`).join(', ')}` });
      writeProgress();
      if (ok && !notes.length) {
        green = true;
        break;
      }
      hadFailures = true;
      feedback = { failures: summarizeFailures(results) || 'All checks passed, but the harness notes above must be fixed.', notes };
      if (round === cfg.caps.rounds) {
        outcome = `round cap hit (${cfg.caps.rounds} rounds) with checks still failing`;
        exit = EXIT.RED;
      }
    }

    if (green) {
      exit = EXIT.GREEN;
      outcome = 'green: every check passes';
      if (cfg.ship !== 'none' && !capHit()) {
        await call('ship', cfg.models.build, shipPrompt({ cfg, hadFailures, runDir: relRun }), { resume: true });
        restoreTampered(root, cfg.protect, snap);
        const after = await runChecks(cfg.checks, { cwd: root, timeoutSec: cfg.doneGate.checkTimeoutSec });
        if (!after.ok) {
          outcome = 'checks failed after the ship step; see the run log';
          exit = EXIT.RED;
        } else outcome = `green and shipped (${cfg.ship})`;
      } else if (cfg.ship !== 'none') outcome = 'green, but a cap was hit before shipping; the work is committed on the branch';
    }
    return finish();
  } catch (err) {
    outcome = `stopped: ${err.message}`;
    if (err.exit !== undefined) exit = err.exit;
    return finish();
  } finally {
    try {
      fs.rmSync(lock, { force: true });
    } catch {
      // ignore
    }
  }

  function finish() {
    const summary = {
      id,
      request: redact(request),
      branch,
      base: { branch: baseBranchName, sha: baseSha },
      outcome,
      exit,
      spentUsd: Number(spent.toFixed(4)),
      minutes: Number(((Date.now() - started) / 60000).toFixed(1)),
      caps: cfg.caps,
      ship: cfg.ship,
      engine: engine.name,
      blueprint: bp ? bp.name : null,
      claude: version,
      dashboard: dashboardUrl,
      rounds,
      undo: baseBranchName ? `git checkout ${baseBranchName} && git branch -D ${branch}` : null
    };
    writeJson(path.join(runDir, 'summary.json'), summary);
    fs.writeFileSync(path.join(runDir, 'report.md'), renderReport(summary, root));
    writeProgress('done');
    logActivity(root, { kind: 'run', stage: 'end', text: `run ${id}: ${outcome}` });
    log('');
    log(`Result: ${outcome}`);
    log(`  spent $${summary.spentUsd.toFixed(2)} in ${summary.minutes} min over ${rounds.length} Claude call(s)`);
    log(`  report: ${relRun}/report.md`);
    if (branch && branch !== baseBranchName) log(`  undo:   ${lh(root)} restore --run ${id}`);
    return summary;
  }
}

export function renderReport(s, root = s.root) {
  const lines = [
    `# lightsout run ${s.id}`,
    '',
    `- **Outcome:** ${s.outcome}`,
    `- **Branch:** ${s.branch} (from ${s.base.branch} @ ${String(s.base.sha).slice(0, 7)})`,
    `- **Spent:** $${s.spentUsd.toFixed(2)} of $${s.caps.usd} · ${s.minutes} of ${s.caps.minutes} min`,
    `- **Ship mode:** ${s.ship}`,
    `- **Engine:** ${s.engine || 'cli'} (${s.claude || 'unknown'})`,
    ...(s.blueprint ? [`- **Blueprint:** ${s.blueprint}`] : []),
    `- **Dashboard:** ${s.dashboard ? `${s.dashboard} (live code graph, hot spots, tests and this run)` : `run \`${lh(root)} dashboard\` to see the code graph, hot spots, tests and this run`}`,
    '',
    '## Request',
    '',
    s.request,
    '',
    '## Calls',
    '',
    '| # | stage | model | result | cost | seconds | checks |',
    '| - | - | - | - | - | - | - |',
    ...s.rounds.map((r, i) => `| ${i + 1} | ${r.stage} | ${r.model} | ${r.ok ? 'ok' : r.killed ? 'time cap' : `exit ${r.exitCode}`} | $${r.costUsd.toFixed(2)} | ${r.seconds} | ${(r.checks || []).map((c) => `${c.name}:${c.skipped ? 'skip' : c.ok ? 'pass' : 'fail'}`).join(' ')} |`),
    '',
    '## Undo',
    '',
    s.undo ? `\`${s.undo}\`` : 'Nothing to undo.',
    ''
  ];
  return lines.join('\n');
}

/**
 * Copy the blueprint's ops template into the repo (missing files only), register it in .mcp.json,
 * and add the MCP smoke check to the config. Commits what changed. Returns what was added.
 */
export function addOpsServer(root, bp, cfg) {
  const added = [];
  const touched = [];
  if (!fs.existsSync(path.join(root, bp.ops.dir, 'server.mjs'))) {
    for (const [rel, bytes] of opsTemplateFiles(bp)) {
      const abs = path.join(root, rel);
      if (fs.existsSync(abs)) continue;
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, bytes);
      touched.push(rel);
    }
    if (touched.length) added.push(`MCP ops server in ${bp.ops.dir}/`);
  }
  const mcp = mcpJsonFor(root);
  if (mcp.text) {
    fs.writeFileSync(path.join(root, '.mcp.json'), mcp.text);
    touched.push('.mcp.json');
    added.push('lightsout-ops in .mcp.json');
  }
  if (!cfg.checks.some((c) => c.name === SMOKE_CHECK_NAME)) {
    cfg.checks.push(smokeCheck(bp));
    const onDisk = readJson(configPath(root), {});
    onDisk.checks = cfg.checks;
    writeJson(configPath(root), onDisk);
    touched.push(path.relative(root, configPath(root)).split(path.sep).join('/'));
    added.push(`check ${SMOKE_CHECK_NAME}`);
  }
  if (touched.length) {
    git(root, ['add', '--', ...touched]);
    git(root, ['commit', '-m', `chore: add the ${bp.name} blueprint's MCP ops server and smoke check`, '--no-verify']);
  }
  return added;
}
