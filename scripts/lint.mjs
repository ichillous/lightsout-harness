// Lint without dependencies: syntax-check every script, parse every JSON file,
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
      const expected = isAgent ? path.basename(f, '.md') : path.basename(path.dirname(f));
      if (name && name.trim() !== expected) problems.push(`${rel}: name "${name}" should be "${expected}"`);
    }
  }
}

if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`lint: ${files.length} files ok`);
