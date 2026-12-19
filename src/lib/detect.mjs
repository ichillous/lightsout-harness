// Detects the code host, base branch and the project's check commands.
import fs from 'node:fs';
import path from 'node:path';
import { git, originUrl, currentBranch } from '../../harness/hooks/lib/git.mjs';

export function detectHost(url) {
  const u = String(url || '').toLowerCase();
  if (!u) return 'other';
  if (u.includes('github.com')) return 'github';
  if (u.includes('bitbucket.org')) return 'bitbucket-cloud';
  if (u.includes('/scm/') || u.includes('bitbucket')) return 'bitbucket-server';
  return 'other';
}

export function detectBaseBranch(root) {
  const sym = git(root, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD']);
  if (sym) return sym.trim().replace(/^refs\/remotes\/origin\//, '');
  for (const b of ['main', 'master', 'trunk', 'develop']) {
    if (git(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${b}`]) !== null) return b;
  }
  return currentBranch(root) || 'main';
}

const NPM_DEFAULT_TEST = /no test specified/;

function exists(root, ...names) {
  return names.some((n) => fs.existsSync(path.join(root, n)));
}

function readJsonSafe(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

/** Returns [{name, cmd, required}] for the stacks found at the repo root. */
export function detectChecks(root, platform = process.platform) {
  const checks = [];
  const win = platform === 'win32';

  const pkg = readJsonSafe(path.join(root, 'package.json'));
  if (pkg && pkg.scripts) {
    const pm = exists(root, 'pnpm-lock.yaml') ? 'pnpm' : exists(root, 'yarn.lock') ? 'yarn' : exists(root, 'bun.lockb', 'bun.lock') ? 'bun' : 'npm';
    const run = (s) => (pm === 'npm' ? `npm run ${s}` : `${pm} run ${s}`);
    if (pkg.scripts.test && !NPM_DEFAULT_TEST.test(pkg.scripts.test)) checks.push({ name: 'test', cmd: pm === 'yarn' ? 'yarn test' : `${pm} test`, required: true });
    if (pkg.scripts.lint) checks.push({ name: 'lint', cmd: run('lint'), required: true });
    if (pkg.scripts.typecheck) checks.push({ name: 'typecheck', cmd: run('typecheck'), required: true });
  }

  if (exists(root, 'pom.xml')) {
    const mvn = exists(root, 'mvnw') ? (win ? 'mvnw.cmd' : './mvnw') : 'mvn';
    checks.push({ name: 'test', cmd: `${mvn} -q -B test`, required: true });
  } else if (exists(root, 'build.gradle', 'build.gradle.kts')) {
    const gradle = exists(root, 'gradlew') ? (win ? 'gradlew.bat' : './gradlew') : 'gradle';
    checks.push({ name: 'test', cmd: `${gradle} test`, required: true });
  }

  if (exists(root, 'pyproject.toml', 'setup.py', 'setup.cfg', 'pytest.ini', 'tox.ini')) {
    const py = readText(path.join(root, 'pyproject.toml'));
    if (exists(root, 'tests', 'test', 'pytest.ini') || /pytest/.test(py)) checks.push({ name: 'pytest', cmd: 'python -m pytest -q', required: true });
    if (/\[tool\.ruff/.test(py)) checks.push({ name: 'ruff', cmd: 'ruff check .', required: true });
  }

  if (exists(root, 'go.mod')) {
    checks.push({ name: 'go-test', cmd: 'go test ./...', required: true });
    checks.push({ name: 'go-vet', cmd: 'go vet ./...', required: true });
  }

  if (exists(root, 'Cargo.toml')) checks.push({ name: 'cargo-test', cmd: 'cargo test', required: true });

  let entries = [];
  try {
    entries = fs.readdirSync(root);
  } catch {
    entries = [];
  }
  if (entries.some((e) => e.endsWith('.sln') || e.endsWith('.csproj'))) checks.push({ name: 'dotnet-test', cmd: 'dotnet test', required: true });

  if (exists(root, 'Gemfile') && exists(root, 'spec')) checks.push({ name: 'rspec', cmd: 'bundle exec rspec', required: true });

  // Unique by name, first one wins.
  const seen = new Set();
  return checks.filter((c) => (seen.has(c.name) ? false : seen.add(c.name)));
}

export function detectAll(root) {
  const url = originUrl(root);
  return { host: detectHost(url), baseBranch: detectBaseBranch(root), checks: detectChecks(root) };
}
