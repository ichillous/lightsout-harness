// What the spec session is told about the stack: keep the one that is there, or, in an empty
// folder, a default that runs on Mac, Windows and Linux with nothing else to install.
import fs from 'node:fs';
import path from 'node:path';

const IGNORE = new Set(['.git', '.lightsout', '.claude', 'CLAUDE.md', '.gitignore', '.mcp.json', 'node_modules', '.DS_Store', 'README.md', 'LICENSE']);

/** True when the folder holds no code of its own yet. */
export function isEmptyProject(root) {
  let entries = [];
  try {
    entries = fs.readdirSync(root);
  } catch {
    return true;
  }
  return entries.filter((e) => !IGNORE.has(e)).length === 0;
}

const MARKERS = [
  ['package.json', 'Node.js (package.json)'],
  ['pom.xml', 'Java with Maven'],
  ['build.gradle', 'Java/Kotlin with Gradle'],
  ['build.gradle.kts', 'Kotlin with Gradle'],
  ['pyproject.toml', 'Python (pyproject.toml)'],
  ['requirements.txt', 'Python (requirements.txt)'],
  ['go.mod', 'Go'],
  ['Cargo.toml', 'Rust'],
  ['Gemfile', 'Ruby'],
  ['composer.json', 'PHP']
];

export function detectStack(root) {
  const found = MARKERS.filter(([f]) => fs.existsSync(path.join(root, f))).map(([, s]) => s);
  try {
    if (fs.readdirSync(root).some((e) => e.endsWith('.sln') || e.endsWith('.csproj'))) found.push('.NET');
  } catch {
    // ignore
  }
  return found;
}

export const DEFAULT_STACK = 'Node.js 20+ and TypeScript. One server that serves the web pages and a JSON API under /api (Express or Fastify; a React front end built with Vite is fine). SQLite for data (better-sqlite3), with migrations in the repo, so nothing else has to be installed. Unit tests with Vitest or node:test. Start command "npm start", which reads the port from the PORT environment variable, and GET /health answering 200.';

export function stackHint(root) {
  if (isEmptyProject(root)) {
    return `The folder is empty: you pick the stack. Unless the request names one, use this default:\n${DEFAULT_STACK}\nIf the request needs something else (a mobile app, a desktop app, a CLI, a Python data tool), pick what a senior engineer would, and write why in decisions.`;
  }
  const found = detectStack(root);
  return found.length ? `The folder already holds code (${found.join(', ')}). Keep that stack and its conventions; build on what is there.` : 'The folder already holds files but no known stack. Read them, then pick a stack that fits them and the request, and write why in decisions.';
}
