// Command line for lightsout-harness. No dependencies: a tiny argument parser.
import fs from 'node:fs';
import path from 'node:path';
import { init, VERSION } from './init.mjs';
import { run, EXIT, ENGINES } from './run.mjs';
import { build } from './build.mjs';
import { restore } from './restore.mjs';
import { doctor } from './doctor.mjs';
import { setup } from './setup.mjs';
import { demo, DEMOS } from './demo.mjs';
import { listBlueprints, getBlueprint, repoSkillPath } from './lib/blueprints.mjs';
import { loadConfig } from '../harness/hooks/lib/common.mjs';
import { repoRoot } from '../harness/hooks/lib/git.mjs';
import { syncAll } from '../harness/hooks/lib/graph-sync.mjs';
import { graphUp, graphDown, graphStatus } from './lib/neo4j-setup.mjs';
import { startDashboard, ensureDashboard, runningDashboard } from './dashboard.mjs';
import { PKG_ROOT } from './init.mjs';
import { loadLessons, pruneLessons, writeLessons } from '../harness/hooks/lib/lessons.mjs';
import { buildContext } from '../harness/hooks/lib/context.mjs';
import { benchGrounding, renderBench, GROUND_HOOK } from './lib/bench.mjs';
import { neo4jFor } from '../harness/hooks/lib/neo4j.mjs';
import { lightsoutCommand, lightsoutPrefix } from './lib/launcher.mjs';

const HELP_TEXT = `lightsout-harness ${VERSION}
A lights-out software factory for Claude Code.

Usage:
  $LH setup [--full] [--dry-run] [--no-sign-in] [--no-init]
      Get this computer ready: installs Git, Claude Code and the GitHub CLI
      (and with --full: uv, Graphify and Neo4j) with the right commands for
      Mac, Windows or Linux, walks you through the sign-ins, then adds the
      setup to the repo you're in. Safe to run again: skips what's there.

  $LH init [--dry-run] [--no-fable]
      Add the 4D setup to this repo: hooks, subagents, skills, lessons memory,
      code graph and a done gate. Backs up every file it changes first.

  $LH build "<what to build>" [options]
      From one paragraph to a running app, with no human in the loop. Works in
      any folder: an empty one gets Git and a stack. Claude writes a spec and a
      feature list, a separate tester writes the checks, then one fresh session
      builds each feature. The harness itself starts the app and runs the checks,
      and only it marks a feature done. At the end your app is running.
        --dir <folder>    build there (created if missing) instead of here
        --resume          carry on after a cap, a crash or Ctrl-C (running build
                          again in the same folder does the same)
        --fresh           start over: the old plan is moved aside
        --minutes <n>     time cap for this command (default 480)
        --usd <n>         money cap for this command, US dollars (default 150)
        --sessions <n>    most Claude sessions for this command (default 300)
        --session-minutes <n>  --session-usd <n>   caps for one session (45, 10)
        --tries <n>       tries per feature before it is blocked (default 3)
        --no-start        do not leave the app running at the end
        --stop            stop the app a finished build left running
        --blueprint <name>  start from a tested design (see blueprint list).
                          Left out, build uses one when the request clearly
                          fits and says which; none starts from zero.
        --ship, --engine, --permission-mode, --allow-dirty,
        --no-branch       as for run
      Running build with a new paragraph in a finished folder adds to the app.

  $LH run "<what to build>" [options]
      The same as build. Add --classic for the older single-session loop:
      plans with Opus, builds with Sonnet in one session, runs your checks
      itself, and ships on green. Its options:
        --minutes <n>     time cap (default from config, 60)
        --usd <n>         money cap in US dollars (default from config, 20)
        --rounds <n>      most build/fix rounds (default from config, 6)
        --ship <mode>     pr-automerge | pr | branch | none
        --allow-dirty     run even with uncommitted changes
        --no-branch       work on the current branch instead of lightsout/<id>
        --permission-mode <mode>  Claude Code permission mode (default auto;
                          bypassPermissions only inside a sandbox)
        --engine <name>   sdk | cli. sdk drives the Claude Agent SDK in-process;
                          cli spawns "claude -p". Default: sdk when the SDK is
                          installed, else cli.
        --blueprint <name>  build from an app blueprint, for example erp:
                          Claude reads its skill pack first, and the app gets an
                          MCP ops server so Claude can run it afterwards.

  $LH demo machine-shop [--serve] [--dir <folder>]
      See the ERP blueprint work. Copies a finished ERP for a 20-person machine
      shop to a new folder, starts it and its MCP ops server, and runs a day in
      the plant over MCP: receive a PO, make parts, ship UPS, print labels,
      what's late, the audit log. Needs no Claude account. --serve keeps the
      dashboard open after the day.
  $LH demo machine-shop --build [run options]
      Claude builds the ERP for real from the shop's one-paragraph description
      (run --blueprint erp in a new repo). Uses your Claude plan; caps apply.

  $LH blueprint list        Show the app blueprints.
  $LH blueprint show <name> Show what a blueprint holds.

  $LH restore [<backup-id>] [--list]
      Undo init: put changed files back and remove the files it added.
  $LH restore --run <run-id> [--delete-branch]
      Undo a run: switch back to the branch you started from.

  $LH doctor          Check that everything is set up.

  Code graph (Neo4j, with .lightsout/graph.json as the fallback):
  $LH graph           Bring the code graph up to date now (and Neo4j, if it's up).
  $LH graph up        Start this repo's Neo4j (Docker or the installed server), set its
                                        password, create the schema and sync the graph.
  $LH graph down      Stop it. The data stays.
  $LH graph status    Is it up, how big is the graph, when was the last sync.
  $LH graph sync      Sync what changed (resumes a partial sync).
  $LH graph rebuild   Wipe and rebuild the graph from the code.
  $LH graph queries   Print saved queries for Neo4j Browser.
  $LH graph bench     Time the lookup Claude gets before each edit (Neo4j and graph.json)
                                        on this repo, and the whole hook end to end.

  $LH dashboard [--port <n>] [--background]
      Open the live dashboard on http://127.0.0.1:4747/ (read-only, this computer only):
      architecture map, hot spots, test coverage, build progress, lessons, activity.
      It refreshes itself on every code change.

  $LH context "<prompt>"   Show the 4D context a prompt would get.
  $LH lessons prune   Drop expired lessons, merge duplicates.
  $LH --version | --help

Exit codes for build and run: 0 everything passes, 1 something still fails or is
blocked, 2 a cap was hit or Ctrl-C (carry on with --resume), 3 setup problem.
`;

// The text above is lined up for a command 21 characters wide (as "lightsout-harness xxx").
const HELP_WIDTH = 21;

/** The help, with every command written the way that works here (see lightsoutPrefix). */
export function helpText(prefix = lightsoutPrefix()) {
  const pad = ' '.repeat(Math.max(0, prefix.length - HELP_WIDTH));
  // Lines that continue a one-line command's description line up under it.
  return HELP_TEXT.split('\n').map((l) => (/^ {40}\S/.test(l) ? pad + l : l).split('$LH').join(prefix)).join('\n');
}

const FLAGS_WITH_VALUES = new Set(['profile', 'minutes', 'usd', 'rounds', 'ship', 'run', 'permission-mode', 'claude', 'engine', 'blueprint', 'dir', 'port', 'idle-minutes', 'samples', 'sessions', 'session-minutes', 'session-usd', 'tries']);

export function parseArgs(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      pos.push(...argv.slice(i + 1));
      break;
    }
    if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split(/=(.*)/s);
      if (v !== undefined) flags[k] = v;
      else if (FLAGS_WITH_VALUES.has(k)) flags[k] = argv[++i];
      else flags[k] = true;
    } else if (a === '-h') flags.help = true;
    else if (a === '-v') flags.version = true;
    else pos.push(a);
  }
  return { cmd: pos[0], args: pos.slice(1), flags };
}

const SHIP_MODES = ['pr-automerge', 'pr', 'branch', 'none'];

function num(v, name) {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`--${name} needs a number above 0.`);
  return n;
}

export async function main(argv = process.argv.slice(2)) {
  const { cmd, args, flags } = parseArgs(argv);
  if (flags.version) {
    console.log(VERSION);
    return 0;
  }
  if (flags.help || !cmd || cmd === 'help') {
    console.log(helpText());
    return 0;
  }
  try {
    switch (cmd) {
      case 'setup': {
        const profile = flags.full ? 'full' : flags.profile || process.env.LIGHTSOUT_PROFILE || 'core';
        const r = await setup({ profile, dryRun: !!flags['dry-run'], signIn: !flags['no-sign-in'], initRepo: !flags['no-init'], graph: !flags['no-graph'] });
        return r.ok ? 0 : 1;
      }
      case 'init':
        init({ dryRun: !!flags['dry-run'], fable: !flags['no-fable'] });
        return 0;
      case 'build':
      case 'run': {
        if (flags.ship && !SHIP_MODES.includes(flags.ship)) throw new Error(`--ship must be one of: ${SHIP_MODES.join(', ')}`);
        if (flags.engine !== undefined && !ENGINES.includes(flags.engine)) throw new Error(`--engine must be one of: ${ENGINES.join(', ')}`);
        if (cmd === 'build' || !(flags.classic || flags.rounds !== undefined)) {
          const b = await build(args.join(' '), buildOptions(flags));
          return b.exit;
        }
        const s = await run(args.join(' '), {
          minutes: num(flags.minutes, 'minutes'),
          usd: num(flags.usd, 'usd'),
          rounds: num(flags.rounds, 'rounds'),
          ship: flags.ship,
          allowDirty: !!flags['allow-dirty'],
          noBranch: !!flags['no-branch'],
          permissionMode: flags['permission-mode'],
          engine: flags.engine,
          blueprint: flags.blueprint,
          claudeBin: flags.claude
        });
        return s.exit;
      }
      case 'demo': {
        if (!args[0] || args[0] === 'list') {
          for (const [n, d] of Object.entries(DEMOS)) console.log(`${n.padEnd(14)} ${d.title}`);
          console.log(`\nRun one: ${lightsoutCommand('demo machine-shop')}`);
          return 0;
        }
        if (flags.ship && !SHIP_MODES.includes(flags.ship)) throw new Error(`--ship must be one of: ${SHIP_MODES.join(', ')}`);
        if (flags.engine !== undefined && !ENGINES.includes(flags.engine)) throw new Error(`--engine must be one of: ${ENGINES.join(', ')}`);
        const r = await demo(args[0], {
          dir: flags.dir,
          build: !!flags.build,
          serve: !!flags.serve,
          minutes: num(flags.minutes, 'minutes'),
          usd: num(flags.usd, 'usd'),
          rounds: num(flags.rounds, 'rounds'),
          ship: flags.ship,
          engine: flags.engine,
          claudeBin: flags.claude
        });
        return r.exit;
      }
      case 'blueprint':
      case 'blueprints':
        return blueprintCommand(args);
      case 'restore':
        restore({ id: args[0], list: !!flags.list, runId: flags.run, deleteBranch: !!flags['delete-branch'] });
        return 0;
      case 'doctor':
        return (await doctor({ claudeBin: flags.claude })).ok ? 0 : 1;
      case 'graph':
        return graphCommand(args[0], flags);
      case 'dashboard': {
        const root = repoRoot(process.cwd());
        if (!root) throw new Error('This folder is not inside a git repository.');
        if (flags.background) {
          const url = await ensureDashboard(root, { idleMinutes: flags['idle-minutes'] ? Number(flags['idle-minutes']) : 720 });
          console.log(url ? `Dashboard: ${url}  (running in the background; it updates itself)` : `The dashboard did not start. Run it in the foreground to see why: ${lightsoutCommand('dashboard', { dir: root })}`);
          return url ? 0 : 1;
        }
        const cur = runningDashboard(root);
        if (cur) {
          console.log(`Dashboard is already running: ${cur.url}`);
          return 0;
        }
        const port = flags.port !== undefined ? Number(flags.port) : undefined;
        if (port !== undefined && (!Number.isInteger(port) || port < 0 || port > 65535)) throw new Error('--port needs a number from 0 to 65535.');
        const d = await startDashboard({ root, port, idleMinutes: flags['idle-minutes'] ? Number(flags['idle-minutes']) : 0 });
        console.log('Press Ctrl+C to stop it.');
        await new Promise((resolve) => {
          const stop = () => d.close().then(resolve);
          process.once('SIGINT', stop);
          process.once('SIGTERM', stop);
          d.server.once('close', resolve);
        });
        return 0;
      }
      case 'context': {
        const root = repoRoot(process.cwd());
        if (!root) throw new Error('This folder is not inside a git repository.');
        console.log(buildContext(root, args.join(' '), loadConfig(root)) || '(nothing in the graph or lessons matches that prompt)');
        return 0;
      }
      case 'lessons': {
        if (args[0] !== 'prune') throw new Error(`Usage: ${lightsoutCommand('lessons prune')}`);
        const root = repoRoot(process.cwd());
        if (!root) throw new Error('This folder is not inside a git repository.');
        const before = loadLessons(root);
        const after = pruneLessons(before);
        writeLessons(root, after);
        console.log(`Lessons: ${before.length} -> ${after.length}`);
        return 0;
      }
      default:
        console.error(`Unknown command "${cmd}".\n`);
        console.log(helpText());
        return EXIT.SETUP;
    }
  } catch (err) {
    console.error(`lightsout-harness: ${err.message}`);
    return err.exit ?? EXIT.SETUP;
  }
}

/** The options `build` takes from the command line. */
export function buildOptions(flags) {
  return {
    dir: flags.dir,
    resume: !!flags.resume,
    fresh: !!flags.fresh,
    stop: !!flags.stop,
    start: flags['no-start'] ? false : undefined,
    minutes: num(flags.minutes, 'minutes'),
    usd: num(flags.usd, 'usd'),
    sessions: num(flags.sessions, 'sessions'),
    sessionMinutes: num(flags['session-minutes'], 'session-minutes'),
    sessionUsd: num(flags['session-usd'], 'session-usd'),
    tries: num(flags.tries, 'tries'),
    ship: flags.ship,
    allowDirty: !!flags['allow-dirty'],
    noBranch: !!flags['no-branch'],
    permissionMode: flags['permission-mode'],
    engine: flags.engine,
    blueprint: flags.blueprint,
    claudeBin: flags.claude
  };
}

async function graphCommand(sub, flags) {
  const root = repoRoot(process.cwd());
  if (!root) throw new Error('This folder is not inside a git repository.');
  const cfg = loadConfig(root);
  const report = (st) => {
    console.log(`Code graph: ${st.files} files (${st.changed} changed, ${st.removed} removed)${st.partial ? ', partial: run it again to finish' : ''}${st.backend === 'neo4j' ? `, synced to Neo4j (${st.upserted} sent)` : ', in .lightsout/graph.json'}`);
    if (st.neo4jError) console.log(`  Neo4j: ${st.neo4jError}`);
    return st.ok ? 0 : 1;
  };
  switch (sub || 'update') {
    case 'update':
    case 'sync':
      return report(await syncAll(root, cfg, { reason: 'command', budgetMs: 300000, log: console.log }));
    case 'rebuild':
      return report(await syncAll(root, cfg, { full: true, reason: 'rebuild', budgetMs: 600000, log: console.log }));
    case 'up': {
      const up = await graphUp(root, { cfg });
      if (!up.ok) return 1;
      if (flags['no-sync']) return 0;
      return report(await syncAll(root, cfg, { client: up.client, reason: 'graph up', budgetMs: 300000, log: console.log }));
    }
    case 'down':
      graphDown(root);
      return 0;
    case 'status':
      return (await graphStatus(root)).ok ? 0 : 1;
    case 'bench': {
      const client = neo4jFor(root, cfg, { ignoreDown: true, timeoutMs: 5000 });
      const r = await benchGrounding(root, { client, samples: flags.samples ? Number(flags.samples) : 30, hookScript: GROUND_HOOK(PKG_ROOT) });
      console.log(renderBench(r));
      return r.error ? 1 : 0;
    }
    case 'queries':
      console.log(fs.readFileSync(path.join(PKG_ROOT, 'harness', 'neo4j', 'queries.cypher'), 'utf8'));
      return 0;
    default:
      throw new Error(`Usage: ${lightsoutCommand('graph [up | down | status | sync | rebuild | queries | bench]')}`);
  }
}

function blueprintCommand(args) {
  const [sub = 'list', name] = args;
  if (sub === 'list') {
    const all = listBlueprints();
    if (!all.length) console.log('No blueprints in this version.');
    const width = Math.max(0, ...all.map((b) => b.name.length));
    for (const b of all) console.log(`${b.name.padEnd(width)}  ${b.title}${b.ops ? `  (MCP ops server: ${b.ops.tools.length} tools)` : ''}`);
    if (all.length) console.log(`\nUse one: ${lightsoutCommand('build --blueprint <name> "describe the app"')}\nLeave --blueprint out and build picks one when the request clearly fits.`);
    return 0;
  }
  if (sub === 'show') {
    if (!name) throw new Error(`Usage: ${lightsoutCommand('blueprint show <name>')}`);
    const b = getBlueprint(name);
    console.log(`${b.name}: ${b.title}`);
    console.log(b.description);
    console.log('');
    console.log(`In a repo after init: ${repoSkillPath(b)}`);
    console.log(`Files (${(b.bytes / 1024).toFixed(1)} KB): ${b.files.join(', ')}`);
    if (b.ops) console.log(`MCP ops server: copied to ${b.ops.dir}/ on the first build. Tools: ${b.ops.tools.join(', ')}`);
    console.log('');
    console.log(fs.readFileSync(b.skillFile, 'utf8'));
    return 0;
  }
  throw new Error(`Usage: ${lightsoutCommand('blueprint list')} | ${lightsoutCommand('blueprint show <name>')}`);
}
