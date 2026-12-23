// Lint without dependencies: syntax-check every script (JS, bash, PowerShell), parse every JSON file,
// and check the frontmatter of every agent and skill.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const problems = [];

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', '.git'].includes(e.name)) continue;
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) walk(abs, out);
    else out.push(abs);
  }
  return out;
}

const files = walk(root);
for (const f of files) {
  const rel = path.relative(root, f);
  if (/\.(mjs|js)$/.test(f)) {
    const r = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' });
    if (r.status !== 0) problems.push(`${rel}: ${r.stderr.trim()}`);
    const text = fs.readFileSync(f, 'utf8');
    if (/\bconsole\.log\(['"]debug/i.test(text)) problems.push(`${rel}: leftover debug log`);
  }
  if (f.endsWith('.sh') && process.platform !== 'win32') {
    const r = spawnSync('bash', ['-n', f], { encoding: 'utf8' });
    if (r.status !== 0) problems.push(`${rel}: ${r.stderr.trim()}`);
  }
  if (f.endsWith('.ps1') && process.platform === 'win32') {
    const parse = `$e=$null; [System.Management.Automation.Language.Parser]::ParseFile('${f.replace(/'/g, "''")}', [ref]$null, [ref]$e) | Out-Null; if ($e) { $e | ForEach-Object { $_.ToString() }; exit 1 }`;
    const r = spawnSync('powershell', ['-NoProfile', '-Command', parse], { encoding: 'utf8' });
    if (r.status !== 0) problems.push(`${rel}: ${(r.stdout + r.stderr).trim()}`);
  }
  if (f.endsWith('.json')) {
    try {
      JSON.parse(fs.readFileSync(f, 'utf8'));
    } catch (err) {
      problems.push(`${rel}: invalid JSON (${err.message})`);
    }
  }
  const isAgent = rel.split(path.sep).join('/').startsWith('harness/agents/');
  const isSkill = rel.endsWith('SKILL.md');
  if (isAgent || isSkill) {
    const text = fs.readFileSync(f, 'utf8');
    const fm = text.match(/^---\n([\s\S]*?)\n---\n/);
    if (!fm) problems.push(`${rel}: missing frontmatter`);
    else {
      for (const key of isAgent ? ['name', 'description', 'tools', 'model'] : ['name', 'description']) {
        if (!new RegExp(`^${key}: .+`, 'm').test(fm[1])) problems.push(`${rel}: frontmatter needs "${key}"`);
      }
      const name = (fm[1].match(/^name: (.+)$/m) || [])[1];
      const posix = rel.split(path.sep).join('/');
      const bpDir = posix.match(/^harness\/blueprints\/([^/]+)\/SKILL\.md$/);
      const expected = isAgent ? path.basename(f, '.md') : bpDir ? `lightsout-blueprint-${bpDir[1]}` : path.basename(path.dirname(f));
      if (name && name.trim() !== expected) problems.push(`${rel}: name "${name}" should be "${expected}"`);
    }
  }
}

// Blueprints: a manifest, a SKILL.md, every linked reference file present, the pack small enough to read,
// and an ops template with a server and a smoke check.
const BP = path.join(root, 'harness', 'blueprints');
const BLUEPRINT_MAX_BYTES = 25 * 1024;
for (const name of fs.existsSync(BP) ? fs.readdirSync(BP) : []) {
  const dir = path.join(BP, name);
  if (!fs.statSync(dir).isDirectory()) continue;
  const where = `harness/blueprints/${name}`;
  let manifest = null;
  try {
    manifest = JSON.parse(fs.readFileSync(path.join(dir, 'blueprint.json'), 'utf8'));
  } catch {
    problems.push(`${where}: needs a valid blueprint.json`);
    continue;
  }
  if (manifest.name !== name) problems.push(`${where}/blueprint.json: name should be "${name}"`);
  const skill = path.join(dir, manifest.skill || 'SKILL.md');
  if (!fs.existsSync(skill)) {
    problems.push(`${where}: missing ${manifest.skill || 'SKILL.md'}`);
    continue;
  }
  const bpFiles = walk(dir);
  for (const md of bpFiles.filter((x) => x.endsWith('.md'))) {
    for (const [, link] of fs.readFileSync(md, 'utf8').matchAll(/\]\(([^)#\s]+\.md)\)/g)) {
      if (/^[a-z]+:/i.test(link)) continue;
      if (!fs.existsSync(path.join(path.dirname(md), link))) problems.push(`${path.relative(root, md)}: links to missing ${link}`);
    }
  }
  const bytes = bpFiles.reduce((n, x) => n + fs.statSync(x).size, 0);
  if (bytes > BLUEPRINT_MAX_BYTES) problems.push(`${where}: ${bytes} bytes; keep a blueprint under ${BLUEPRINT_MAX_BYTES}`);
  if (manifest.ops) {
    const tpl = path.join(root, 'harness', 'templates', String(manifest.ops.template || ''));
    for (const need of ['server.mjs', 'smoke.mjs', 'adapter.mjs']) if (!fs.existsSync(path.join(tpl, need))) problems.push(`${where}: ops template "${manifest.ops.template}" needs ${need}`);
    if (!manifest.ops.dir || /^[/\\]|\.\./.test(manifest.ops.dir)) problems.push(`${where}/blueprint.json: ops.dir must be a relative path inside the repo`);
    if (!Array.isArray(manifest.ops.tools) || !manifest.ops.tools.length) problems.push(`${where}/blueprint.json: ops.tools must list the tools`);
  }
}

if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`lint: ${files.length} files ok`);
