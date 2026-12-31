// `lightsout-harness build "<what to build>"`: from one paragraph to a running app, with no human
// in the loop. Each phase is a fresh Claude session; the memory is on disk in .lightsout/build/.
//   spec        one session turns the paragraph into spec.md (with "Done when"), features.json, app.json
//   acceptance  a separate session writes the checks from the spec only; builders cannot change them
//   build       one fresh session per feature. The HARNESS runs the project checks, starts the app,
//               runs that feature's check and every earlier one, and alone sets the status
//   review      a read-only reviewer per milestone; blocking findings become fix work
//   finish      the app is started and left running; REPORT.md; a pull request when there is a remote
// State is saved before and after every step, so a cap, a crash or Ctrl-C resumes where it stopped.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadConfig, configPath, readJson, writeJson, CONFIG_DIR } from '../harness/hooks/lib/common.mjs';
import { repoRoot, git, headSha, currentBranch, dirtyFiles, originUrl } from '../harness/hooks/lib/git.mjs';
import { runChecks, summarizeFailures, countAddedSkips, runCommand, tail } from '../harness/hooks/lib/checks.mjs';
import { recheckFlags, flagsCheckResult } from '../harness/hooks/lib/verify.mjs';
import { redact } from '../harness/hooks/lib/redact.mjs';
import { syncAll, logActivity } from '../harness/hooks/lib/graph-sync.mjs';
import { scrubEnv } from './lib/env.mjs';
import { stamp } from './lib/backup.mjs';
import { mergeSettings } from './lib/merge.mjs';
import { harnessAgents } from './lib/sdk-engine.mjs';
import { getBlueprint, pickBlueprint, repoSkillPath, REPO_SMOKE } from './lib/blueprints.mjs';
import { init, VERSION } from './init.mjs';
import { EXIT, pickEngine, resolveClaude, claudeAvailable, claudeFeatures, snapshotProtected, restoreTampered, acquireLock, addOpsServer } from './run.mjs';
import { ensureDashboard } from './dashboard.mjs';
import {
  BUILD_DIR,
  buildPaths,
  ensureBuildDir,
  loadState,
  saveState,
  newState,
  loadFeatures,
  saveFeatures,
  loadApp,
  harnessNote,
  appendDecision,
  normalizeFeatures,
  normalizeApp,
  buildOrder,
  counts,
  milestones,
  withDoneWhen,
  acceptanceScript,
  LOCKED_FOR_BUILDER
} from './lib/build/state.mjs';
import { startApp, waitHealthy, appLog, runAcceptance, scriptParses, freePort, startDetached, killPid, pidAlive, manifestHash, healthUrl, ACCEPTANCE_LIB } from './lib/build/app.mjs';
import { sessionRunner } from './lib/build/session.mjs';
import { answerOf, blockedClaim } from './lib/build/parse.mjs';
import { stackHint, isEmptyProject } from './lib/build/stack.mjs';
import { lh } from './lib/launcher.mjs';
import { SPEC_SCHEMA, REVIEW_SCHEMA, AUDIT_SCHEMA, specPrompt, specRepairPrompt, acceptancePrompt, buildPrompt, fixPrompt, auditPrompt, reviewPrompt, reviewFixPrompt, shipBuildPrompt } from './lib/build/prompts.mjs';

/** Thrown to stop the build cleanly (a cap, Ctrl-C). State is saved; `build --resume` carries on. */
class Stop extends Error {
  constructor(reason, kind = 'cap') {
    super(reason);
    this.kind = kind;
  }
}

// Never a bare "build/": it would hide .lightsout/build/, the build's own memory.
const HEAVY_IGNORES = ['node_modules/', 'dist/', 'coverage/', '.venv/', '__pycache__/', '*.log', '.env', '.env.*', '!.env.example'];

/** A new project: git init on main, an identity if none is set, and a first commit. */
export function createRepo(dir) {
  fs.mkdirSync(dir, { recursive: true });
  if (git(dir, ['init', '-q']) === null) throw Object.assign(new Error(`Could not run "git init" in ${dir}. Is Git installed? Run: ${lh(dir)} setup`), { exit: EXIT.SETUP });
  git(dir, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
  if (!(git(dir, ['config', 'user.email']) || '').trim()) {
    git(dir, ['config', 'user.email', 'lightsout@localhost']);
    git(dir, ['config', 'user.name', 'lightsout-harness']);
  }
  ensureIgnores(dir);
  git(dir, ['add', '-A']);
  if (git(dir, ['commit', '-q', '-m', 'chore: start a new project', '--allow-empty', '--no-verify']) === null) throw Object.assign(new Error('Could not make the first commit. Set your Git name and email: git config --global user.email "you@example.com"'), { exit: EXIT.SETUP });
  return fs.realpathSync(dir);
}

/** Keep dependency folders and secrets out of git in a project the build starts from nothing. */
export function ensureIgnores(dir) {
  const file = path.join(dir, '.gitignore');
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const have = new Set(text.split(/\r?\n/).map((l) => l.trim()));
  const missing = HEAVY_IGNORES.filter((l) => !have.has(l));
  if (missing.length) fs.writeFileSync(file, `${text}${text && !text.endsWith('\n') ? '\n' : ''}${missing.join('\n')}\n`);
}

/** Commit everything that changed. Returns true when a commit was made. */
export function commitAll(root, message) {
  git(root, ['add', '-A']);
  const staged = git(root, ['diff', '--cached', '--name-only']);
  if (!staged || !staged.trim()) return false;
  return git(root, ['commit', '-q', '-m', message, '--no-verify']) !== null;
}

/** Undo the code changes made since `sha` with a new commit (history is never rewritten). .lightsout/ is kept. */
export function undoCodeSince(root, sha, message) {
  const diff = spawnSync('git', ['diff', '--binary', 'HEAD', sha, '--', '.', ':(exclude).lightsout'], { cwd: root, maxBuffer: 256 * 1024 * 1024, windowsHide: true });
  if (diff.status !== 0 || !diff.stdout || !diff.stdout.length) return false;
  const ap = spawnSync('git', ['apply', '--whitespace=nowarn', '-'], { cwd: root, input: diff.stdout, windowsHide: true });
  if (ap.status !== 0) return false;
  return commitAll(root, message);
}

function projectChecks(cfg, app) {
  const out = [];
  const seen = new Set();
  for (const c of [...(cfg.checks || []), ...((app && app.checks) || [])]) {
    if (!c || !c.cmd || seen.has(c.cmd)) continue;
    seen.add(c.cmd);
    out.push({ name: c.name, cmd: c.cmd, required: c.required !== false, needsEnv: c.needsEnv });
  }
  return out;
}

function firstLine(text) {
  return String(text || '').split('\n').find((l) => l.trim()) || '';
}

function plural(n, word) {
  if (word === 'try') return `${n} ${n === 1 ? 'try' : 'tries'}`;
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/** True when two paths name the same folder (Windows: case, slashes and 8.3 short names don't matter). */
function samePath(a, b) {
  const real = (p) => {
    try {
      return fs.realpathSync.native(p);
    } catch {
      return path.resolve(p);
    }
  };
  const x = path.resolve(real(a));
  const y = path.resolve(real(b));
  return process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y;
}

/** `lightsout-harness build --stop`: stop the app a finished build left running. */
export function stopBuiltApp({ dir, log = console.log } = {}) {
  const root = repoRoot(dir || process.cwd());
  const st = root ? loadState(root) : null;
  if (!st || !st.app || !st.app.pid) {
    log('No app from a build is running here.');
    return { stopped: false };
  }
  const alive = pidAlive(st.app.pid);
  if (alive) killPid(st.app.pid);
  st.app = null;
  saveState(root, st);
  log(alive ? 'Stopped the app.' : 'The app was not running anymore.');
  return { stopped: alive };
}

export async function build(request, opts = {}) {
  const log = opts.log || console.log;
  if (opts.stop) {
    stopBuiltApp({ dir: opts.dir || opts.cwd, log });
    return { exit: EXIT.GREEN, outcome: 'stopped the app' };
  }
  const wanted = String(request || '').trim();
  const dir = path.resolve(opts.dir || opts.cwd || process.cwd());

  // ---- the folder: create it, and git init it when it is not a repo yet ----
  fs.mkdirSync(dir, { recursive: true });
  let root = repoRoot(dir);
  // How to run build again, typed where the person is now (the launcher when they are in the build folder).
  const here = path.resolve(opts.cwd || process.cwd());
  const again = (args) => {
    const where = path.resolve(root || dir);
    return samePath(where, here) ? `${lh(where)} build${args}` : `${lh(here)} build${args} --dir "${where}"`;
  };
  const ownRepoWanted = opts.dir && root && path.resolve(root) !== fs.realpathSync(dir) && isEmptyProject(dir);
  const engineRoot = root && !ownRepoWanted ? root : dir;
  const cfg0 = loadConfig(engineRoot);
  const engine = await pickEngine({ requested: opts.engine || cfg0.engine, root: engineRoot, opts });
  const bin = resolveClaude(opts);
  let claudeVersion;
  let features = null;
  if (engine.name === 'sdk') claudeVersion = `Claude Agent SDK ${engine.sdk.version}`;
  else {
    claudeVersion = claudeAvailable(bin);
    if (!claudeVersion) throw Object.assign(new Error(`Claude Code was not found ("${bin} --version" failed). Install it and sign in (${lh(dir)} setup does both), then run this again.`), { exit: EXIT.SETUP });
    features = claudeFeatures(bin);
  }

  let createdRepo = false;
  let justCreated = false;
  if (!root || ownRepoWanted) {
    const prior = loadState(dir);
    if (!wanted && !prior) throw Object.assign(new Error(`Tell it what to build, for example: ${again(' "a booking site for a barber shop"')}`), { exit: EXIT.SETUP });
    log(`New project in ${dir}: setting up Git.`);
    root = createRepo(dir);
    createdRepo = true;
    justCreated = true;
  }

  const P = buildPaths(root);
  let st = loadState(root);
  if (opts.fresh && st) {
    const old = path.join(root, CONFIG_DIR, `build-old-${stamp()}`);
    fs.renameSync(P.dir, old);
    log(`Moved the earlier build to ${path.relative(root, old)}. Starting over.`);
    st = null;
  }
  let mode;
  if (st && st.phase !== 'done') {
    mode = 'resume';
    if (wanted && redact(wanted) !== st.request) log('A build is already under way here, so it carries on with that one. To start over instead, add --fresh.');
  } else if (st && wanted) mode = 'extend';
  else if (st) mode = 'reopen';
  else if (!wanted) throw Object.assign(new Error(opts.resume ? `There is no build to carry on with in this folder. Start one: ${again(' "what to build"')}` : `Tell it what to build, for example: ${again(' "a booking site for a barber shop"')}`), { exit: EXIT.SETUP });
  else mode = 'new';
  if (st && !createdRepo) createdRepo = !!st.createdRepo;

  // Your own uncommitted work is never mixed into a build. Checked before anything is written.
  const dirtyNow = dirtyFiles(root).filter((f) => !f.startsWith('.lightsout/'));
  // In a project the build itself created, every file is the build's: save changes rather than stop.
  if (dirtyNow.length && mode === 'extend' && createdRepo && !opts.allowDirty) {
    commitAll(root, 'chore: save changes made since the last build');
    log('Saved the changes made since the last build in a commit.');
  } else if (dirtyNow.length && (mode === 'new' || mode === 'extend') && !opts.allowDirty && !justCreated) {
    throw Object.assign(new Error(`You have uncommitted changes (${dirtyNow.slice(0, 5).join(', ')}${dirtyNow.length > 5 ? ', ...' : ''}). Commit or stash them first, or add --allow-dirty.`), { exit: EXIT.SETUP });
  }

  // ---- the harness itself: hooks, subagents, skills, config ----
  // The blueprint: the one named (--blueprint, or the config), the one this build started with, or,
  // for a new build, the one the request clearly fits. `--blueprint none` builds from zero.
  const named = opts.blueprint || cfg0.blueprint || (st && st.blueprint) || null;
  let bpName = named && String(named).toLowerCase() !== 'none' ? named : null;
  if (!named && mode === 'new') {
    const pick = pickBlueprint(wanted);
    if (pick) {
      bpName = pick.name;
      log(`Using the ${pick.name} blueprint, because the request says ${pick.matched.map((w) => `"${w}"`).join(', ')}. To build without it, add --blueprint none.`);
    }
  }
  const bp = bpName ? getBlueprint(bpName) : null;
  // Set up, or bring up to date: hooks from an older version do not know the build's roles.
  const installed = readJson(path.join(root, '.claude', 'lightsout', 'installed.json'), null);
  const needsInit = !fs.existsSync(configPath(root)) || !installed || installed.version !== VERSION || (bp && (!fs.existsSync(path.join(root, repoSkillPath(bp))) || !fs.existsSync(path.join(root, REPO_SMOKE))));
  let setupFiles = [];
  if (needsInit) {
    const s = init({ cwd: root, log: () => {} });
    setupFiles = [...s.created, ...s.modified];
  }
  if (createdRepo || isEmptyProject(root)) ensureIgnores(root);


  const lock = acquireLock(root);
  writeJson(lock, { pid: process.pid, id: st ? st.id : 'build', at: new Date().toISOString(), kind: 'build' });

  const ctl = new AbortController();
  const onSignal = () => {
    if (ctl.signal.aborted) return;
    log('\nStopping. Saving where the build is...');
    ctl.abort();
  };
  process.on('SIGINT', onSignal);
  if (opts.signal) {
    if (opts.signal.aborted) onSignal();
    else opts.signal.addEventListener('abort', onSignal, { once: true });
  }

  const cfg = loadConfig(root);
  const B = cfg.build;
  const caps = {
    minutes: opts.minutes ?? B.total.minutes,
    usd: opts.usd ?? B.total.usd,
    sessions: opts.sessions ?? B.total.sessions,
    sessionMinutes: opts.sessionMinutes ?? B.session.minutes,
    sessionUsd: opts.sessionUsd ?? B.session.usd,
    maxTries: Math.max(1, Math.round(opts.tries ?? B.maxTries))
  };
  if (opts.ship) cfg.ship = opts.ship;
  const models = { spec: cfg.models.plan, acceptance: cfg.models.plan, build: cfg.models.build, review: cfg.models.plan, audit: cfg.models.plan, last: cfg.models.plan, ...(B.models || {}) };
  const permissionMode = opts.permissionMode || cfg.permissionMode;
  const blueprint = bp ? { name: bp.name, skillPath: repoSkillPath(bp), opsDir: bp.ops ? bp.ops.dir : null } : null;
  const started = Date.now();
  const run = { usd: 0, sessions: 0 };
  let features_ = loadFeatures(root) || [];
  let app = (loadApp(root) && normalizeApp(loadApp(root)).app) || null;
  let dashboardUrl = null;
  let exit = EXIT.RED;
  let outcome = '';
  let appUrl = null;

  const elapsed = () => Date.now() - started;
  const byId = () => new Map(features_.map((f) => [f.id, f]));
  const capHit = () => {
    if (ctl.signal.aborted) return 'you pressed Ctrl-C';
    if (run.usd >= caps.usd - 0.01) return `the money cap ($${caps.usd}) was reached`;
    if (run.sessions >= caps.sessions) return `the session cap (${caps.sessions} sessions) was reached`;
    if (elapsed() >= caps.minutes * 60000 - 5000) return `the time cap (${caps.minutes} min) was reached`;
    return null;
  };

  const save = () => {
    if (!st) return;
    st.totals.ms = (st.totals.msBefore || 0) + elapsed();
    saveState(root, st);
    writeProgress('running');
  };
  const writeProgress = (status) => {
    if (!st) return;
    try {
      const c = counts(features_);
      writeJson(path.join(root, CONFIG_DIR, 'runs', `build-${st.id}`, 'progress.json'), {
        id: `build-${st.id}`,
        kind: 'build',
        status,
        request: st.request,
        branch: st.branch,
        phase: st.phase,
        current: st.current,
        features: c,
        caps: { minutes: caps.minutes, usd: caps.usd, rounds: caps.sessions },
        spentUsd: Number(st.totals.usd.toFixed(4)),
        minutes: Number((st.totals.ms / 60000).toFixed(1)),
        rounds: st.sessions.slice(-200).map((s) => ({ stage: s.feature ? `${s.stage} ${s.feature}` : s.stage, model: s.model, ok: s.ok, killed: s.killed, costUsd: s.costUsd, seconds: s.seconds })),
        engine: engine.name,
        outcome: st.outcome,
        exit: status === 'running' ? null : exit,
        dashboard: dashboardUrl,
        startedAt: st.createdAt,
        updatedAt: new Date().toISOString()
      });
    } catch {
      // the dashboard file is optional
    }
  };

  const runSettings = path.join(root, CONFIG_DIR, 'state', 'build-settings.json');
  writeJson(runSettings, mergeSettings({}));
  const baseEnv = { ...scrubEnv(process.env, cfg.secrets.passEnv), CLAUDE_AGENT_SDK_CLIENT_APP: `lightsout-harness/${VERSION}` };
  const runSession = sessionRunner({ root, cfg, engine, bin, features, baseEnv, settingsFile: runSettings, permissionMode, agents: engine.name === 'sdk' ? harnessAgents(root, cfg) : null, signal: ctl.signal });

  const locksFor = (role) => {
    const base = [...cfg.protect];
    if (role === 'acceptance') return [...base, `${BUILD_DIR}/features.json`, `${BUILD_DIR}/state.json`, `${BUILD_DIR}/app.json`, `${BUILD_DIR}/acceptance/_lib.mjs`];
    return [...base, ...LOCKED_FOR_BUILDER];
  };

  /** One Claude session, with the locked files snapshotted before and put back after. */
  const session = async (stage, { role, model, prompt, schema = null, feature = null }) => {
    const cap = capHit();
    if (cap) throw new Stop(cap, ctl.signal.aborted ? 'interrupt' : 'cap');
    const lockList = locksFor(role);
    st.current = { ...(st.current || {}), stage, feature, since: new Date().toISOString() };
    save();
    const snap = snapshotProtected(root, lockList);
    const timeoutMs = Math.max(1000, Math.min(caps.sessionMinutes * 60000, caps.minutes * 60000 - elapsed()));
    const budgetUsd = Math.max(0.01, Math.min(caps.sessionUsd, caps.usd - run.usd));
    const s = await runSession(stage, { role, model, prompt, timeoutMs, budgetUsd, schema, feature });
    s.tampered = restoreTampered(root, lockList, snap);
    run.usd += s.costUsd;
    run.sessions++;
    st.totals.usd += s.costUsd;
    st.totals.sessions++;
    st.sessions.push({ n: st.totals.sessions, stage, role, feature, model, ok: s.ok, killed: s.killed, costUsd: s.costUsd, seconds: s.seconds, sessionId: s.sessionId, log: s.log, tampered: s.tampered.length || undefined, at: new Date().toISOString() });
    save();
    if (s.aborted || ctl.signal.aborted) throw new Stop('you pressed Ctrl-C', 'interrupt');
    return s;
  };

  // ---- the harness's own verdict: checks, app, acceptance (this feature + every earlier pass) ----
  const verify = async ({ feature = null, sinceSha = null, tampered = [] } = {}) => {
    const notes = [];
    const sections = [];
    if (tampered.length) notes.push(`A session changed files the harness owns (${tampered.map((t) => t.split(path.sep).join('/')).join(', ')}). The harness put them back.`);
    if (sinceSha) {
      const skips = countAddedSkips(git(root, ['diff', sinceSha, '--', '.', ':(exclude).lightsout']) || '');
      if (skips) notes.push(`The changes add ${plural(skips, 'skipped or disabled test')}. Remove the skips and make the tests pass.`);
    }
    let installFailed = null;
    if (app && app.install) {
      const h = manifestHash(root);
      if (h && h !== st.installHash) {
        const r = await runCommand(app.install, { cwd: root, timeoutSec: B.installTimeoutSec });
        if (r.code === 0) st.installHash = h;
        else installFailed = `### install failed (exit ${r.code})\n$ ${app.install}\n${redact(tail(r.output))}`;
      }
    }
    if (installFailed) sections.push(installFailed);
    const checks = projectChecks(cfg, app);
    const cr = checks.length ? await runChecks(checks, { cwd: root, timeoutSec: cfg.doneGate.checkTimeoutSec }) : { ok: true, results: [] };
    let flags = [];
    try {
      flags = recheckFlags(root);
    } catch {
      flags = [];
    }
    const checkResults = flags.length ? [...cr.results, flagsCheckResult(flags, root)] : cr.results;
    const checksOk = cr.ok && !flags.length;
    if (!checksOk) sections.push(summarizeFailures(checkResults));

    const passedIds = buildOrder(features_).filter((f) => f.status === 'passed' && (!feature || f.id !== feature.id)).map((f) => f.id);
    const ids = feature ? [feature.id, ...passedIds] : passedIds;
    let acc = [];
    let appError = null;
    if (ids.length) {
      if (app && app.start) {
        const port = await freePort();
        const handle = await startApp(root, app, { port });
        try {
          const h = await waitHealthy(handle, app, { timeoutSec: B.appStartSec });
          if (!h.ok) appError = `### the app did not start\n$ ${app.start}  (PORT=${port}, health ${healthUrl(app, port)})\n${h.error}\n\nWhat the app printed:\n${appLog(handle) || '(nothing)'}`;
          else acc = await runAcceptance(root, ids, { baseUrl: handle.url, port, timeoutSec: B.acceptanceTimeoutSec, concurrency: B.acceptanceConcurrency });
        } finally {
          await handle.stop();
        }
      } else acc = await runAcceptance(root, ids, { timeoutSec: B.acceptanceTimeoutSec, concurrency: B.acceptanceConcurrency });
    }
    if (appError) sections.push(appError);
    const mine = feature ? acc.find((a) => a.id === feature.id) : null;
    const regressions = acc.filter((a) => (!feature || a.id !== feature.id) && !a.ok);
    if (feature && mine && !mine.ok) sections.push(`### acceptance check ${feature.id} failed\n$ node ${acceptanceScript(feature.id)}\n${mine.tail || '(no output)'}`);
    for (const r of regressions) sections.push(`### REGRESSION: ${r.id} passed before and fails now\n$ node ${acceptanceScript(r.id)}\n${r.tail || '(no output)'}`);
    const ok = !installFailed && checksOk && !appError && (!feature || (mine && mine.ok)) && !regressions.length && !notes.length;
    if (ctl.signal.aborted) throw new Stop('you pressed Ctrl-C', 'interrupt');
    return {
      ok,
      notes,
      checksOk,
      appError,
      regressions: regressions.map((r) => r.id),
      featureOk: !!(mine && mine.ok),
      checks: checkResults.map((x) => ({ name: x.name, ok: x.ok, skipped: !!x.skipped })),
      report: [...notes.map((n) => `- ${n}`), ...sections].join('\n\n').slice(0, 20000) || 'Everything the harness checked passed.',
      line: regressions.length ? `it broke ${regressions.map((r) => r.id).join(', ')}, which passed before` : notes[0] || firstLine(sections[0] ? sections[0].replace(/^###\s*/, '') : '')
    };
  };

  const setStatus = (f, status, reason = null) => {
    f.status = status;
    f.reason = reason;
    if (status === 'passed') f.passedAt = new Date().toISOString();
    saveFeatures(root, features_);
  };

  const orderIndex = (f) => buildOrder(features_).findIndex((x) => x.id === f.id) + 1;
  const featureLog = (f, word, extra = '') => log(`  ${f.id} ${f.title.slice(0, 44).padEnd(44)} ${word}${extra ? `  ${extra}` : ''}`);

  try {
    // ---- state, branch, dashboard ----
    if (setupFiles.length || justCreated) commitAll(root, 'chore: set up lightsout-harness');
    if (mode === 'new') {
      const id = stamp();
      let branch = currentBranch(root);
      const baseBranch = branch;
      if (!createdRepo && !opts.noBranch) {
        branch = `lightsout/build-${id}`;
        if (git(root, ['checkout', '-q', '-b', branch]) === null) throw Object.assign(new Error(`Could not create branch ${branch}.`), { exit: EXIT.SETUP });
      }
      ensureBuildDir(root);
      st = newState({ id, request: redact(wanted), engine: engine.name, branch, baseBranch, createdRepo });
      st.claude = claudeVersion;
      st.blueprint = bp ? bp.name : null;
    } else {
      ensureBuildDir(root);
      st.totals.msBefore = st.totals.ms || 0;
      st.stopped = null;
      if (st.branch && currentBranch(root) !== st.branch) {
        commitAll(root, 'chore: save work left by an interrupted build');
        if (git(root, ['checkout', '-q', st.branch]) === null) throw Object.assign(new Error(`Could not switch to the build's branch ${st.branch}.`), { exit: EXIT.SETUP });
      }
      if (mode === 'resume' && commitAll(root, 'chore: save work left by an interrupted build session')) log('Saved the work an interrupted session left behind.');
      if (mode === 'extend') {
        st.extensions.push({ request: redact(wanted), at: new Date().toISOString() });
        st.phase = 'spec';
        st.outcome = null;
      }
    }
    save();
    if (opts.dashboard !== false && process.env.LIGHTSOUT_DASHBOARD !== '0' && !process.env.NODE_TEST_CONTEXT && !(cfg.dashboard && cfg.dashboard.autoStart === false)) {
      dashboardUrl = await ensureDashboard(root).catch(() => null);
    }
    logActivity(root, { kind: 'build', stage: mode, text: `build ${st.id} ${mode}: ${st.request.slice(0, 120)}` });
    if (mode === 'resume') log(`Carrying on with the build (${st.phase}${st.current && st.current.feature ? `, ${st.current.feature}` : ''}).`);
    else if (mode === 'new') log(`lightsout build ${st.id}`);
    log(`  folder ${root}  branch ${st.branch}  engine ${engine.name}  caps: ${caps.minutes} min, $${caps.usd}, ${caps.sessions} sessions`);
    if (dashboardUrl) log(`  dashboard ${dashboardUrl}`);

    // ---- spec ----
    if (st.phase === 'spec') {
      const extend = mode === 'extend' && features_.length;
      const existing = extend ? { count: features_.length, lastId: features_[features_.length - 1].id, lastMilestone: Math.max(...features_.map((f) => f.milestone)) } : null;
      const prompt = specPrompt({ request: wanted || st.request, stack: stackHint(root), blueprint, existing });
      log(extend ? 'Spec: adding the new request to the plan.' : 'Spec: turning the request into a plan.');
      let s = await session('spec', { role: 'spec', model: models.spec, prompt, schema: SPEC_SCHEMA });
      let parsed = readSpec(answerOf(s, 'features'), existing ? features_ : []);
      if (parsed.errors.length) {
        s = await session('spec-fix', { role: 'spec', model: models.spec, prompt: `${prompt}\n\n${specRepairPrompt({ errors: parsed.errors })}${s.text ? `\n\nYour earlier answer:\n${s.text.slice(0, 20000)}` : ''}`, schema: SPEC_SCHEMA });
        parsed = readSpec(answerOf(s, 'features'), existing ? features_ : []);
      }
      if (parsed.errors.length) throw Object.assign(new Error(`The spec could not be made: ${parsed.errors.slice(0, 5).join('; ')}. The sessions' replies are in ${BUILD_DIR}/logs/. Run the same command again to retry.`), { exit: EXIT.SETUP });
      let added = parsed.features;
      if (existing) {
        const shift = Math.min(...added.map((f) => f.milestone)) <= existing.lastMilestone ? existing.lastMilestone : 0;
        added = added.map((f) => ({ ...f, milestone: f.milestone + shift }));
        features_ = [...features_, ...added];
        app = app || parsed.app;
        if (app && parsed.app) for (const c of parsed.app.checks) if (!app.checks.some((x) => x.cmd === c.cmd)) app.checks.push(c);
      } else {
        features_ = added;
        app = parsed.app;
      }
      fs.writeFileSync(P.spec, withDoneWhen(parsed.spec, parsed.doneWhen, features_));
      saveFeatures(root, features_);
      writeJson(P.app, app);
      for (const d of parsed.decisions) appendDecision(root, `spec: ${d}`);
      // The project checks become the repo's checks too, so the done gate guards later hand edits.
      if (!cfg.checks.length && app.checks.length) {
        const onDisk = readJson(configPath(root), {});
        onDisk.checks = app.checks.map((c) => ({ ...c, required: true }));
        writeJson(configPath(root), onDisk);
        cfg.checks = onDisk.checks;
      }
      if (bp && bp.ops) addOpsServer(root, bp, cfg);
      harnessNote(root, `spec ${existing ? 'extended' : 'written'}: ${plural(added.length, 'new feature')} in ${plural(new Set(added.map((f) => f.milestone)).size, 'milestone')}. ${app.start ? `Start: ${app.start}, health ${app.health}.` : 'No server.'}`);
      commitAll(root, `build: spec, ${plural(added.length, 'feature')} in ${plural(new Set(added.map((f) => f.milestone)).size, 'milestone')}`);
      log(`  ${plural(added.length, 'feature')} in ${plural(new Set(added.map((f) => f.milestone)).size, 'milestone')}.`);
      st.phase = 'acceptance';
      save();
    }
    if (!app) app = normalizeApp(loadApp(root)).app;

    // ---- acceptance: written from the spec only, by a separate session, then locked ----
    if (st.phase === 'acceptance') {
      fs.mkdirSync(P.acceptance, { recursive: true });
      fs.writeFileSync(P.lib, ACCEPTANCE_LIB);
      log('Acceptance checks: a separate tester writes them from the spec.');
      for (const m of milestones(features_)) {
        const need = () => features_.filter((f) => f.milestone === m && ['pending', 'failed', 'building'].includes(f.status) && !scriptParses(root, f.id));
        for (let attempt = 1; attempt <= 2 && need().length; attempt++) {
          await session('acceptance', { role: 'acceptance', model: models.acceptance, prompt: acceptancePrompt({ features: need(), app, milestone: m }) });
        }
        for (const f of need()) setStatus(f, 'blocked', 'no acceptance check could be written for it');
        commitAll(root, `test(acceptance): checks for milestone ${m}`);
      }
      harnessNote(root, `acceptance checks written for ${plural(features_.filter((f) => scriptParses(root, f.id)).length, 'feature')}; they are locked for builders.`);
      commitAll(root, 'build: acceptance checks are ready');
      st.phase = 'build';
      save();
    }
    fs.writeFileSync(P.lib, ACCEPTANCE_LIB);

    // ---- build: one fresh session per feature; the harness grades ----
    if (st.phase === 'build') {
      const checks = projectChecks(cfg, app);
      // After a crash or a stop, check that what passed still passes before building more.
      if (mode === 'resume' && features_.some((f) => f.status === 'passed')) {
        const v = await verify({});
        for (const id of v.regressions) {
          const f = byId().get(id);
          setStatus(f, 'failed', 'it passed before the build stopped and fails now');
          f.tries = 0;
        }
        if (v.regressions.length) log(`  ${plural(v.regressions.length, 'feature')} stopped passing while the build was stopped; rebuilding: ${v.regressions.join(', ')}`);
      }
      st.lastFailure = st.lastFailure || {};
      let next;
      while ((next = buildOrder(features_).find((f) => ['pending', 'building', 'failed'].includes(f.status)))) {
        const f = next;
        const dep = f.dependsOn.map((d) => byId().get(d)).find((d) => d && d.status === 'blocked');
        if (dep) {
          setStatus(f, 'blocked', `needs ${dep.id}, which is blocked`);
          featureLog(f, 'blocked', `(needs ${dep.id})`);
          harnessNote(root, `${f.id} blocked: needs ${dep.id}, which is blocked.`);
          continue;
        }
        // Earlier milestones are reviewed before later work starts (also after a resume).
        for (const m of milestones(features_)) if (m < f.milestone) await maybeReview(m, checks);
        await buildFeature(f, checks);
        await maybeReview(f.milestone, checks);
      }
      for (const m of milestones(features_)) await maybeReview(m, checks);
      st.phase = 'finish';
      st.current = null;
      save();
    }

    // ---- finish: final check, report, pull request, and the app left running ----
    if (st.phase === 'finish' || st.phase === 'done') {
      const reopening = st.phase === 'done';
      let finalOk = true;
      if (!reopening) {
        const v = features_.some((f) => f.status === 'passed') ? await verify({}) : { ok: true, regressions: [] };
        finalOk = v.ok;
        if (!v.ok) {
          for (const id of v.regressions) setStatus(byId().get(id), 'failed', 'failed the final check');
          harnessNote(root, `final check: ${v.line}`);
        }
        const c = counts(features_);
        st.outcome = `${c.passed} of ${c.total} features pass${c.blocked ? `, ${c.blocked} blocked` : ''}${finalOk ? '' : ', the final check found problems'}`;
        fs.writeFileSync(P.report, renderBuildReport({ st, features: features_, app, caps, root }));
        commitAll(root, `build: report (${st.outcome})`);
        if (originUrl(root) && cfg.ship !== 'none' && st.branch !== st.baseBranch) {
          log('Shipping: opening a pull request.');
          try {
            await session('ship', { role: 'builder', model: models.build, prompt: shipBuildPrompt({ cfg, reportRel: `${BUILD_DIR}/REPORT.md` }) });
          } catch (err) {
            if (!(err instanceof Stop)) throw err;
            log(`  not shipped: ${err.message}`);
          }
        }
      }
      if (opts.start !== false && app && app.start) appUrl = await leaveRunning();
      const c = counts(features_);
      exit = c.passed === c.total && finalOk ? EXIT.GREEN : EXIT.RED;
      st.phase = 'done';
      st.current = null;
      save();
      if (!reopening) writeJson(path.join(root, CONFIG_DIR, 'runs', `build-${st.id}`, 'summary.json'), { id: `build-${st.id}`, kind: 'build', outcome: st.outcome, exit, base: { branch: st.baseBranch }, branch: st.branch });
      outcome = st.outcome;
      log('');
      log(`Built ${c.passed} of ${plural(c.total, 'feature')}.${c.blocked ? ` ${c.blocked} ${c.blocked === 1 ? 'is' : 'are'} blocked; why is in ${BUILD_DIR}/REPORT.md.` : ''}`);
      if (appUrl) {
        log(`Your app is running. Open ${appUrl}`);
        log(`To stop it, type: ${again(' --stop')}`);
      } else if (app && app.start && opts.start !== false) log(`The app did not start. What it printed is in ${BUILD_DIR}/logs/app.log.`);
      else if (app && !app.start) log(`This app has no server. How to use it is in ${BUILD_DIR}/spec.md.`);
      log(`Report: ${BUILD_DIR}/REPORT.md  (spent $${st.totals.usd.toFixed(2)} over ${plural(st.totals.sessions, 'session')}, ${(st.totals.ms / 60000).toFixed(0)} min)`);
    }
  } catch (err) {
    if (err instanceof Stop) {
      exit = EXIT.CAP;
      if (st) {
        st.stopped = { reason: err.message, at: new Date().toISOString() };
        save();
      }
      const c = counts(features_);
      const cur = st && st.current && st.current.feature ? byId().get(st.current.feature) : null;
      const where = st && st.phase === 'build' && c.total ? `feature ${cur ? orderIndex(cur) : c.passed + c.blocked + 1} of ${c.total}` : `the ${st ? st.phase : 'spec'} step`;
      outcome = `stopped at ${where}: ${err.message}`;
      log('');
      log(`Stopped at ${where} because ${err.message}.`);
      log(`Run \`${again(' --resume')}\` to carry on.`);
      if (err.kind === 'cap') log('To give it more room, add for example --usd 300 or --minutes 900.');
    } else {
      outcome = `stopped: ${err.message}`;
      exit = err.exit !== undefined ? err.exit : EXIT.SETUP;
      if (st) {
        st.stopped = { reason: err.message, at: new Date().toISOString() };
        try {
          save();
        } catch {
          // ignore
        }
      }
      log(`lightsout-harness build: ${err.message}`);
    }
  } finally {
    process.removeListener('SIGINT', onSignal);
    writeProgress('done');
    try {
      fs.rmSync(lock, { force: true });
    } catch {
      // ignore
    }
  }
  const c = counts(features_);
  return { id: st ? st.id : null, exit, outcome, root, phase: st ? st.phase : null, branch: st ? st.branch : null, features: c, url: appUrl, spentUsd: st ? Number(st.totals.usd.toFixed(4)) : 0, sessions: st ? st.totals.sessions : 0, report: `${BUILD_DIR}/REPORT.md`, engine: engine.name };

  // ---------------------------------------------------------------------------------------------

  async function buildFeature(f, checks) {
    if (!f.startSha || f.status === 'pending') f.startSha = headSha(root);
    if (!st.milestoneStart[f.milestone]) st.milestoneStart[f.milestone] = f.startSha;
    st.current = { feature: f.id };
    setStatus(f, 'building', f.reason);
    save();
    const total = features_.length;
    const done = features_.filter((x) => x.status === 'passed' || x.status === 'blocked').length;
    let failures = st.lastFailure[f.id] || null;
    let notes = [];
    let claim = null;
    let last = null;
    while (f.tries < caps.maxTries) {
      const attempt = f.tries + 1;
      const smokeIds = buildOrder(features_).filter((x) => x.status === 'passed').slice(-3).map((x) => x.id);
      const prompt = !failures ? buildPrompt({ feature: f, app, checks, done, total, blueprint, smokeIds }) : fixPrompt({ feature: f, app, checks, attempt, maxTries: caps.maxTries, failures, notes, blueprint });
      const s = await session(attempt === 1 && !failures ? 'build' : 'fix', { role: 'builder', feature: f.id, model: attempt >= caps.maxTries && caps.maxTries > 1 ? models.last : models.build, prompt });
      f.tries = attempt;
      commitAll(root, `chore(${f.id}): save uncommitted work from the session`);
      claim = blockedClaim(s.text);
      last = await verify({ feature: f, sinceSha: f.startSha, tampered: s.tampered });
      if (s.killed) last.notes.push('The last session ran out of time before it finished.');
      if (last.ok) return pass(f);
      failures = last.report;
      notes = last.notes;
      st.lastFailure[f.id] = failures;
      setStatus(f, 'failed', last.line || 'its checks failed');
      featureLog(f, `try ${attempt} failed`, last.line.slice(0, 80));
      harnessNote(root, `${f.id} try ${attempt} of ${caps.maxTries} failed: ${last.line}`);
      save();
      if (claim) break;
    }

    // Out of tries, or the builder says it cannot be done: the tester checks its own check once.
    if (!st.audits[f.id]) {
      const before = fs.existsSync(path.join(root, acceptanceScript(f.id))) ? fs.readFileSync(path.join(root, acceptanceScript(f.id)), 'utf8') : null;
      const a = await session('audit', { role: 'acceptance', model: models.audit, feature: f.id, prompt: auditPrompt({ feature: f, failures: failures || 'no output', claim }), schema: AUDIT_SCHEMA });
      const ans = answerOf(a, 'verdict') || {};
      const after = fs.existsSync(path.join(root, acceptanceScript(f.id))) ? fs.readFileSync(path.join(root, acceptanceScript(f.id)), 'utf8') : null;
      const changed = after !== null && after !== before && scriptParses(root, f.id);
      st.audits[f.id] = { verdict: changed ? 'check-fixed' : 'check-right', reason: String(ans.reason || '').slice(0, 500), at: new Date().toISOString() };
      save();
      if (changed) {
        commitAll(root, `test(acceptance): ${f.id} check corrected by the tester`);
        harnessNote(root, `${f.id}: the tester corrected its check (${st.audits[f.id].reason || 'no reason given'}).`);
        last = await verify({ feature: f, sinceSha: f.startSha });
        if (last.ok) return pass(f);
        // One more build try against the corrected check.
        f.tries = Math.min(f.tries, caps.maxTries - 1);
        st.lastFailure[f.id] = last.report;
        setStatus(f, 'failed', last.line);
        save();
        return;
      }
    }

    // Give up on this feature. If it broke earlier work, undo its code so the app stays healthy.
    let reason = claim ? `the builder could not do it: ${claim}` : `still failing after ${plural(f.tries, 'try')}: ${(last && last.line) || 'see the report'}`;
    if (last && (last.regressions.length || !last.checksOk || last.appError)) {
      if (undoCodeSince(root, f.startSha, `revert(${f.id}): undo its changes, they broke ${last.regressions.join(', ') || 'the project checks'}`)) {
        reason += '. Its changes were undone because they broke other work';
        const again = await verify({});
        for (const id of again.regressions) {
          const g = byId().get(id);
          g.tries = 0;
          setStatus(g, 'failed', `broke while ${f.id} was built`);
        }
      }
    }
    setStatus(f, 'blocked', reason.slice(0, 600));
    delete st.lastFailure[f.id];
    st.current = null;
    featureLog(f, 'BLOCKED', reason.slice(0, 90));
    harnessNote(root, `${f.id} blocked: ${reason}`);
    commitAll(root, `build(${f.id}): blocked`);
    save();
  }

  function pass(f) {
    setStatus(f, 'passed', null);
    delete st.lastFailure[f.id];
    st.current = null;
    const cost = st.sessions.filter((s) => s.feature === f.id).reduce((n, s) => n + s.costUsd, 0);
    featureLog(f, 'passed', `(${plural(f.tries, 'try')}, $${cost.toFixed(2)})`);
    harnessNote(root, `${f.id} passed (${plural(f.tries, 'try')}). Every earlier feature still passes.`);
    commitAll(root, `build(${f.id}): passed`);
    save();
    logActivity(root, { kind: 'build', stage: f.id, text: `${f.id} ${f.title} passed` });
    return syncAll(root, cfg, { budgetMs: 20000, reason: `build ${f.id}` }).catch(() => null);
  }

  async function maybeReview(m, checks) {
    if (!B.review || st.reviewed[m]) return;
    const inM = features_.filter((f) => f.milestone === m);
    if (!inM.length || inM.some((f) => !['passed', 'blocked'].includes(f.status))) return;
    const from = st.milestoneStart[m];
    if (!from || !inM.some((f) => f.status === 'passed') || (git(root, ['rev-list', '--count', `${from}..HEAD`]) || '0').trim() === '0') {
      st.reviewed[m] = { at: new Date().toISOString(), skipped: true, findings: [] };
      save();
      return;
    }
    commitAll(root, `build: milestone ${m} before review`);
    const head = headSha(root);
    log(`Review of milestone ${m}.`);
    const s = await session('review', { role: 'reviewer', model: models.review, prompt: reviewPrompt({ milestone: m, fromSha: from, features: inM }), schema: REVIEW_SCHEMA });
    // The reviewer only reads. Anything it changed anyway is put aside (stashed) or undone.
    if (dirtyFiles(root).some((x) => !x.startsWith('.lightsout/'))) git(root, ['stash', 'push', '--include-untracked', '-q', '-m', `lightsout: changes the read-only reviewer made in milestone ${m}`]);
    if (headSha(root) !== head) undoCodeSince(root, head, `revert(review-m${m}): the reviewer only reads`);
    const ans = answerOf(s, 'findings');
    const findings = ans && Array.isArray(ans.findings) ? ans.findings.filter((x) => x && x.problem).map((x) => ({ severity: String(x.severity || 'minor').toLowerCase(), file: x.file ? String(x.file) : undefined, line: Number.isInteger(x.line) ? x.line : undefined, problem: String(x.problem).slice(0, 600), fix: x.fix ? String(x.fix).slice(0, 600) : undefined })) : [];
    const blockers = findings.filter((x) => x.severity === 'blocker');
    st.reviewed[m] = { at: new Date().toISOString(), readable: !!ans, findings, blockers: blockers.length, fixed: blockers.length ? false : null };
    save();
    if (!ans) harnessNote(root, `milestone ${m} review: the reviewer's answer could not be read; nothing to fix from it.`);
    if (!blockers.length) {
      harnessNote(root, `milestone ${m} reviewed: ${plural(findings.length, 'finding')}, no blockers.`);
      commitAll(root, `build: milestone ${m} reviewed`);
      return;
    }
    log(`  ${plural(blockers.length, 'blocking finding')}: fixing.`);
    const fixStart = headSha(root);
    let failures = null;
    for (let attempt = 1; attempt <= caps.maxTries; attempt++) {
      const prompt = `${reviewFixPrompt({ milestone: m, findings: blockers, checks })}${failures ? `\n\nYour last fix broke something. What the harness saw:\n\n${failures}` : ''}`;
      const fs_ = await session('review-fix', { role: 'builder', model: attempt >= caps.maxTries && caps.maxTries > 1 ? models.last : models.build, prompt });
      commitAll(root, `chore(review-m${m}): save uncommitted work from the session`);
      const v = await verify({ sinceSha: fixStart, tampered: fs_.tampered });
      if (v.ok) {
        st.reviewed[m].fixed = true;
        harnessNote(root, `milestone ${m}: ${plural(blockers.length, 'review blocker')} fixed; every passed feature still passes.`);
        commitAll(root, `build: milestone ${m} review fixes checked`);
        save();
        return;
      }
      failures = v.report;
    }
    undoCodeSince(root, fixStart, `revert(review-m${m}): the fixes broke passing features`);
    st.reviewed[m].fixed = false;
    harnessNote(root, `milestone ${m}: the review fixes broke passing features, so they were undone. The findings are in the report.`);
    commitAll(root, `build: milestone ${m} review fixes undone`);
    save();
  }

  async function leaveRunning() {
    if (st.app && st.app.pid && pidAlive(st.app.pid)) killPid(st.app.pid);
    st.app = null;
    const port = await freePort(app.port);
    const h = startDetached(root, app, { port });
    h.child.once('exit', (code, signal) => (h.exited = { code, signal }));
    const ok = await waitHealthy(h, app, { timeoutSec: B.appStartSec });
    if (!ok.ok) {
      killPid(h.pid);
      harnessNote(root, `the app did not start for you: ${ok.error}`);
      return null;
    }
    st.app = { pid: h.pid, port, url: `http://localhost:${port}`, startedAt: new Date().toISOString() };
    return st.app.url;
  }
}

/** Validate and clean the spec answer. existing: features already in the build (extend mode). */
export function readSpec(ans, existing = []) {
  if (!ans || typeof ans !== 'object') return { errors: ['the answer had no JSON object with "spec", "features" and "app"'], features: [], app: null, spec: '', doneWhen: [], decisions: [] };
  const errors = [];
  const existingIds = existing.map((f) => f.id);
  const nf = normalizeFeatures(ans.features, { startIndex: existing.length + 1, existingIds });
  errors.push(...nf.errors);
  if (!ans.app || typeof ans.app !== 'object') errors.push('"app" (install, start, port, health, checks) is missing');
  const na = normalizeApp(ans.app);
  errors.push(...na.errors);
  const spec = typeof ans.spec === 'string' ? ans.spec : '';
  if (!spec.trim()) errors.push('"spec" (the spec text) is empty');
  return {
    errors,
    features: nf.features,
    app: na.app,
    spec,
    doneWhen: Array.isArray(ans.done_when) ? ans.done_when.map(String) : [],
    decisions: Array.isArray(ans.decisions) ? ans.decisions.map(String).slice(0, 50) : []
  };
}

export function renderBuildReport({ st, features, app, caps, root }) {
  const c = counts(features);
  const ms = milestones(features);
  const rows = (m) =>
    buildOrder(features)
      .filter((f) => f.milestone === m)
      .map((f) => `| ${f.id} | ${f.title.replace(/\|/g, '/')} | ${f.status} | ${f.tries} | ${(f.reason || '').replace(/\|/g, '/').replace(/\n/g, ' ')} |`);
  const reviews = Object.entries(st.reviewed || {})
    .filter(([, r]) => !r.skipped)
    .map(([m, r]) => `- Milestone ${m}: ${plural((r.findings || []).length, 'finding')}, ${plural(r.blockers || 0, 'blocker')}${r.blockers ? (r.fixed ? ' (fixed, and every passed feature still passes)' : ' (NOT fixed: the fixes broke passing features and were undone)') : ''}${r.readable === false ? ' (the answer could not be read)' : ''}${(r.findings || []).length ? `\n${r.findings.map((x) => `  - ${x.severity}: ${x.file ? `${x.file}${x.line ? `:${x.line}` : ''} ` : ''}${x.problem}`).join('\n')}` : ''}`);
  const audits = Object.entries(st.audits || {}).map(([id, a]) => `- ${id}: ${a.verdict === 'check-fixed' ? 'the tester corrected the check' : 'the tester kept the check'}${a.reason ? ` (${a.reason})` : ''}`);
  const blocked = features.filter((f) => f.status === 'blocked');
  return [
    `# Build report`,
    '',
    `**${c.passed} of ${c.total} features pass.**${c.blocked ? ` ${c.blocked} blocked.` : ''}`,
    '',
    `- Request: ${st.request}`,
    ...(st.extensions || []).map((e) => `- Added later: ${e.request}`),
    `- Branch: ${st.branch}${st.baseBranch && st.baseBranch !== st.branch ? ` (from ${st.baseBranch})` : ''}`,
    `- Spent: $${st.totals.usd.toFixed(2)} over ${plural(st.totals.sessions, 'session')}, ${(st.totals.ms / 60000).toFixed(0)} min (caps per build command: $${caps.usd}, ${caps.minutes} min, ${caps.sessions} sessions)`,
    `- Engine: ${st.engine}${st.claude ? ` (${st.claude})` : ''}`,
    app && app.start ? `- Start the app: \`${app.start}\` (port from PORT, health ${app.health}). Or type \`${lh(root)} build\` in this folder.` : '- This app has no server.',
    '',
    '## Features',
    '',
    ...ms.flatMap((m) => [`### Milestone ${m}`, '', '| id | feature | status | tries | why |', '| - | - | - | - | - |', ...rows(m), '']),
    ...(blocked.length ? ['## What is left', '', ...blocked.map((f) => `- ${f.id} ${f.title}: ${f.reason}`), '', `To try them again later: fix what the reason says (for example add a missing key to the environment), then run \`${lh(root)} build "<what changed>"\`.`, ''] : []),
    ...(reviews.length ? ['## Reviews', '', ...reviews, ''] : []),
    ...(audits.length ? ['## Checks the tester looked at again', '', ...audits, ''] : []),
    '## How it was checked',
    '',
    'A separate session wrote the acceptance checks from the spec before any code, and builders could not change them. After every feature the harness itself ran the project checks, started the app, and ran that feature\'s check and every earlier one. Only the harness marked a feature passed.',
    ''
  ].join('\n');
}
