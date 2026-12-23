// Command line for lightsout-harness. No dependencies: a tiny argument parser.
import fs from 'node:fs';
import path from 'node:path';
import { init, VERSION } from './init.mjs';
import { run, EXIT, ENGINES } from './run.mjs';
import { restore } from './restore.mjs';
import { doctor } from './doctor.mjs';
import { setup } from './setup.mjs';
import { demo, DEMOS } from './demo.mjs';
import { listBlueprints, getBlueprint, repoSkillPath } from './lib/blueprints.mjs';
import { loadConfig, writeJson } from '../harness/hooks/lib/common.mjs';
import { repoRoot } from '../harness/hooks/lib/git.mjs';
import { buildGraph, graphPath } from '../harness/hooks/lib/graph.mjs';
import { loadLessons, pruneLessons, writeLessons } from '../harness/hooks/lib/lessons.mjs';
import { buildContext } from '../harness/hooks/lib/context.mjs';

const HELP = `lightsout-harness ${VERSION}
A lights-out software factory for Claude Code.

Usage:
  npx lightsout-harness setup [--full] [--dry-run] [--no-sign-in] [--no-init]
      Get this computer ready: installs Git, Claude Code and the GitHub CLI
      (and with --full: uv, Graphify and Neo4j) with the right commands for
      Mac, Windows or Linux, walks you through the sign-ins, then adds the
      setup to the repo you're in. Safe to run again: skips what's there.

  npx lightsout-harness init [--dry-run] [--no-fable]
      Add the 4D setup to this repo: hooks, subagents, skills, lessons memory,
      code graph and a done gate. Backs up every file it changes first.

  npx lightsout-harness run "<what to build>" [options]
      Run the factory with no human in the loop. Plans with Opus, builds with
      Sonnet, runs your checks itself, and ships on green. Stops when the checks
      pass or a cap is hit.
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

  npx lightsout-harness demo machine-shop [--serve] [--dir <folder>]
      See the ERP blueprint work. Copies a finished ERP for a 20-person machine
      shop to a new folder, starts it and its MCP ops server, and runs a day in
      the plant over MCP: receive a PO, make parts, ship UPS, print labels,
      what's late, the audit log. Needs no Claude account. --serve keeps the
      dashboard open after the day.
  npx lightsout-harness demo machine-shop --build [run options]
      Claude builds the ERP for real from the shop's one-paragraph description
      (run --blueprint erp in a new repo). Uses your Claude plan; caps apply.

  npx lightsout-harness blueprint list        Show the app blueprints.
  npx lightsout-harness blueprint show <name> Show what a blueprint holds.

  npx lightsout-harness restore [<backup-id>] [--list]
      Undo init: put changed files back and remove the files it added.
  npx lightsout-harness restore --run <run-id> [--delete-branch]
      Undo a run: switch back to the branch you started from.

  npx lightsout-harness doctor          Check that everything is set up.
  npx lightsout-harness graph           Rebuild the code graph now.
  npx lightsout-harness context "<prompt>"   Show the 4D context a prompt would get.
  npx lightsout-harness lessons prune   Drop expired lessons, merge duplicates.
  npx lightsout-harness --version | --help

Exit codes for run: 0 green, 1 checks still failing, 2 a cap was hit, 3 setup problem.
`;

const FLAGS_WITH_VALUES = new Set(['profile', 'minutes', 'usd', 'rounds', 'ship', 'run', 'permission-mode', 'claude', 'engine', 'blueprint', 'dir']);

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
    console.log(HELP);
    return 0;
  }
  try {
    switch (cmd) {
      case 'setup': {
        const profile = flags.full ? 'full' : flags.profile || process.env.LIGHTSOUT_PROFILE || 'core';
        const r = setup({ profile, dryRun: !!flags['dry-run'], signIn: !flags['no-sign-in'], initRepo: !flags['no-init'] });
        return r.ok ? 0 : 1;
      }
      case 'init':
        init({ dryRun: !!flags['dry-run'], fable: !flags['no-fable'] });
        return 0;
      case 'run': {
        if (flags.ship && !SHIP_MODES.includes(flags.ship)) throw new Error(`--ship must be one of: ${SHIP_MODES.join(', ')}`);
        if (flags.engine !== undefined && !ENGINES.includes(flags.engine)) throw new Error(`--engine must be one of: ${ENGINES.join(', ')}`);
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
          console.log('\nRun one: npx lightsout-harness demo machine-shop');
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
        return doctor({ claudeBin: flags.claude }).ok ? 0 : 1;
      case 'graph': {
        const root = repoRoot(process.cwd());
        if (!root) throw new Error('This folder is not inside a git repository.');
        const g = buildGraph(root, loadConfig(root));
        writeJson(graphPath(root), g);
        console.log(`Code graph: ${Object.keys(g.files).length} files${g.partial ? ' (partial: time or size budget reached)' : ''} -> ${path.relative(root, graphPath(root))}`);
        return 0;
      }
      case 'context': {
        const root = repoRoot(process.cwd());
        if (!root) throw new Error('This folder is not inside a git repository.');
        console.log(buildContext(root, args.join(' '), loadConfig(root)) || '(nothing in the graph or lessons matches that prompt)');
        return 0;
      }
      case 'lessons': {
        if (args[0] !== 'prune') throw new Error('Usage: lightsout-harness lessons prune');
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
        console.log(HELP);
        return EXIT.SETUP;
    }
  } catch (err) {
    console.error(`lightsout-harness: ${err.message}`);
    return err.exit ?? EXIT.SETUP;
  }
}

function blueprintCommand(args) {
  const [sub = 'list', name] = args;
  if (sub === 'list') {
    const all = listBlueprints();
    if (!all.length) console.log('No blueprints in this version.');
    for (const b of all) console.log(`${b.name.padEnd(10)} ${b.title}${b.ops ? `  (MCP ops server: ${b.ops.tools.length} tools)` : ''}`);
    if (all.length) console.log('\nUse one: npx lightsout-harness run --blueprint <name> "describe the plant or app"');
    return 0;
  }
  if (sub === 'show') {
    if (!name) throw new Error('Usage: lightsout-harness blueprint show <name>');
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
  throw new Error('Usage: lightsout-harness blueprint list | blueprint show <name>');
}
