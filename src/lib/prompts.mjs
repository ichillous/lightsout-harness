// The words the factory sends to Claude at each stage of a run.
import { lh } from './launcher.mjs';

export const LIMITS = `Hard limits (never break these):
- Never read, print, copy or commit secrets. Use environment variable names only.
- Never skip, disable, delete or weaken a test to get green. The harness checks for this and fails the round.
- Never edit .lightsout/config.json, .claude/settings.json or .claude/lightsout/. The harness restores them and fails the round.
- Stay on the current lightsout/* branch. Never force-push or push to the base branch.
- Never ask a person anything. Nobody is watching. Decide, write the decision in the plan, and keep going.`;

function blueprintPlanNote(bp) {
  if (!bp) return '';
  return `
Blueprint "${bp.name}": read ${bp.skillPath} first, then the reference files it lists for the modules you turn on. The request is a plain-words description: turn it into the config file the blueprint describes, and put the blueprint's acceptance tests (the T-... names) for every module that is on into the plan's Acceptance tests.${bp.opsDir ? ` Before the build starts, the harness adds the MCP ops server template to ${bp.opsDir}/ and a check ("mcp-smoke") that starts it and lists its tools. Plan the app's REST API so that server's http adapter can call it.` : ''}
`;
}

function blueprintBuildNote(bp) {
  if (!bp) return '';
  return `
Blueprint "${bp.name}": follow ${bp.skillPath} and its reference files.${bp.opsDir ? ` ${bp.opsDir}/ holds the MCP ops server that lets Claude run the app. Keep its tool names, schemas and reason-required writes; point its http adapter at the app's REST API (routes in ${bp.opsDir}/README.md, or change the adapter to match the app). Every write the app does must land in its audit log.` : ''}
`;
}

export function planPrompt({ request, planFile, checksFile, needChecks, cfg, blueprint = null, root }) {
  return `You are the planning stage of the lightsout software factory. No human approves this plan; the build stage starts from it right away.

Request:
"""
${request}
"""

Do this now, without asking questions:
1. Read CLAUDE.md, .lightsout/config.json and .lightsout/lessons.md. Explore the code (use the lightsout-scout subagent for wide searches).
2. Write the plan to ${planFile} with: Goal, Acceptance tests (written before code, each naming its file), Steps (small, ordered, each with the files it owns), Blast radius (callers, their callers and the tests that cover them: run ${lh(root)} context "<file or symbol>"; it reads Neo4j when it is up, else .lightsout/graph.json), Risks.
3. If the request is vague, write the acceptance criteria yourself from the codebase and the request.
${needChecks ? `4. This repo has no checks yet. Write ${checksFile} as a JSON array like [{"name":"test","cmd":"npm test"}] with the exact commands that will prove the work is done (tests first, then lint). The build stage must make these exist and pass.\n` : ''}
${blueprintPlanNote(blueprint)}
Do not write production code in this stage. Base branch: ${cfg.baseBranch}. Ship mode after green: ${cfg.ship}.

${LIMITS}`;
}

export function buildPrompt({ request, planFile, cfg, blueprint = null }) {
  const checks = cfg.checks.map((c) => `- ${c.name}: ${c.cmd}`).join('\n');
  return `You are the build stage of the lightsout software factory. Run end to end with no human in the loop.

Request:
"""
${request}
"""

The plan is in ${planFile}. Follow it; if it is wrong, fix the plan file first, then build.
${blueprintBuildNote(blueprint)}
How to work:
- Use the lightsout-factory skill. Build test first. Use lightsout-builder subagents (Sonnet) for coding tasks, in parallel when they own different files, and lightsout-scout (Haiku) to search and run tests.
- Commit as you go on the current branch with clear messages.
- When you think you are done, run every check below yourself, then ask the lightsout-reviewer subagent to review "git diff ${cfg.baseBranch}...HEAD" and fix its blockers.

Checks the harness will run after you stop (all must pass):
${checks}

${LIMITS}`;
}

export function fixPrompt({ round, failures, notes, cfg }) {
  const advice =
    round >= 4
      ? 'This failure has survived 3 rounds. Ask the lightsout-oracle subagent (Fable) for the root cause and a regression test, then apply its fix.'
      : round === 3
        ? 'Strike 2: ask the lightsout-architect subagent (Opus) to rethink the approach before you change more code.'
        : 'Fix the code so these checks pass.';
  return `The harness ran the checks after your last round and the work is not done yet (round ${round} of ${cfg.caps.rounds}).

${advice}
${notes.length ? `\nHarness notes:\n${notes.map((n) => `- ${n}`).join('\n')}\n` : ''}
${failures}

Fix it, commit, and run the checks again yourself before you stop.

${LIMITS}`;
}

export function shipPrompt({ cfg, hadFailures, runDir }) {
  return `The harness ran every check and all of them pass. The work is green.

Now ship it with the lightsout-ship skill. Ship mode: ${cfg.ship}. Host: ${cfg.host}. Base branch: ${cfg.baseBranch}.
Do not change code in this step. If shipping needs a fix, stop and write why in ${runDir}/ship-notes.md.
${hadFailures ? `\nSomething broke and got fixed during this run. Write one candidate lesson to .lightsout/lessons/inbox/ (tags, broke, fix, rule, evidence) and have the lightsout-lesson-reviewer subagent verify it. Commit the lesson.\n` : ''}
Finish with a short summary: what was built, the pull request link if there is one, and anything left for later.

${LIMITS}`;
}
