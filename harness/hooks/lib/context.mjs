// Builds the 4D context block: files (D1), symbols (D2), edges (D3) and time (D4),
// capped at a token budget (default about 1,500 tokens).
import { estimateTokens } from './common.mjs';
import { ensureGraph, importersOf } from './graph.mjs';
import { recentCommits, isRepo } from './git.mjs';
import { loadLessons, relevantLessons } from './lessons.mjs';
import { redact } from './redact.mjs';

const STOP = new Set(
  'the and for with that this from into have will your what when where which make add fix use using need needs should would could please also then than them they there their about after before build create update change file files code test tests just like into onto over under more most some only every each other new old get set run all any can not but are was were has had its it our out'.split(' ')
);

export function promptWords(prompt) {
  const words = new Set();
  const raw = String(prompt).match(/[A-Za-z_][A-Za-z0-9_]*(?:[./-][A-Za-z0-9_]+)*/g) || [];
  for (const token of raw) {
    const lower = token.toLowerCase();
    if (lower.length >= 3 && !STOP.has(lower)) words.add(lower);
    for (const part of token.split(/[./_-]|(?<=[a-z0-9])(?=[A-Z])/)) {
      const p = part.toLowerCase();
      if (p.length >= 3 && !STOP.has(p)) words.add(p);
    }
  }
  return words;
}

export function rankFiles(graph, words, limit) {
  const scored = [];
  for (const [file, info] of Object.entries(graph.files)) {
    const lowerPath = file.toLowerCase();
    let score = 0;
    const hits = [];
    for (const s of info.symbols) {
      const ls = s.toLowerCase();
      if (words.has(ls)) {
        score += 5;
        hits.push(s);
      } else if (ls.length > 4 && [...words].some((w) => w.length > 3 && ls.includes(w))) {
        score += 1;
        if (hits.length < 6) hits.push(s);
      }
    }
    for (const w of words) if (lowerPath.includes(w)) score += 2;
    if (score > 0) scored.push({ file, score, hits: [...new Set(hits)].slice(0, 6) });
  }
  scored.sort((a, b) => b.score - a.score || a.file.localeCompare(b.file));
  return scored.slice(0, limit);
}

export function buildContext(root, prompt, cfg) {
  if (!isRepo(root)) return '';
  const cap = cfg.context.tokenCap;
  const words = promptWords(prompt);
  if (!words.size) return '';
  const { graph } = ensureGraph(root, cfg);
  const top = rankFiles(graph, words, cfg.context.files);
  const files = top.map((t) => t.file);
  const lessons = relevantLessons(loadLessons(root), files, words, cfg.context.lessons);
  const commits = files.length ? recentCommits(root, files, cfg.context.commits) : [];
  if (!top.length && !lessons.length) return '';

  const sections = ['[lightsout 4D context] Small slice of the codebase for this prompt. Check it against the code before relying on it.'];
  if (lessons.length) {
    sections.push('Lessons that apply (D4), follow these rules:');
    for (const l of lessons) sections.push(`- ${l.id} [${l.tags.join(', ')}]: ${l.rule}`);
  }
  if (top.length) {
    sections.push('Files and symbols (D1-D2):');
    for (const t of top) sections.push(`- ${t.file}${t.hits.length ? `: ${t.hits.join(', ')}` : ''}`);
    const edges = [];
    for (const t of top.slice(0, 3)) {
      const callers = importersOf(graph, t.file).slice(0, 4);
      if (callers.length) edges.push(`- ${t.file} is used by ${callers.join(', ')}`);
    }
    if (edges.length) sections.push('Edges (D3), check these callers before changing behavior:', ...edges);
  }
  if (commits.length) sections.push('Recent commits on these files (D4):', ...commits.map((c) => `- ${c}`));

  // Enforce the token cap: lessons come first, so the least useful lines (oldest commits) drop first.
  let out = redact(sections.join('\n'));
  const lines = out.split('\n');
  while (estimateTokens(lines.join('\n')) > cap && lines.length > 1) lines.pop();
  out = lines.join('\n');
  return out;
}
