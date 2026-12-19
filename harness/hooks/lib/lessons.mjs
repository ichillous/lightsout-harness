// Lessons memory (D4, time): what broke, how it was fixed, and the rule that stops a repeat.
// Format in .lightsout/lessons.md, one block per lesson:
//
// ## L-0001 · 2026-12-18 · tags: src/payments, checkout
// - broke: retries sent duplicate charges
// - fix: reuse the idempotency key on PaymentsClient.charge()
// - rule: every retry path reuses the idempotency key and has a duplicate-charge test
// - evidence: commit 7d41b0e; check "test" red -> green
// - status: verified
// - hits: 0
import fs from 'node:fs';
import path from 'node:path';
import { CONFIG_DIR } from './common.mjs';

export const LESSONS_FILE = 'lessons.md';
export const MAX_LESSONS = 200;

export function lessonsPath(root) {
  return path.join(root, CONFIG_DIR, LESSONS_FILE);
}

export function parseLessons(text) {
  const lessons = [];
  const blocks = String(text || '').split(/\n(?=## L-)/);
  for (const block of blocks) {
    const head = block.match(/^## (L-\d+)\s*·\s*([0-9-]+)\s*·\s*tags:\s*(.*)$/m);
    if (!head) continue;
    const field = (name) => {
      const m = block.match(new RegExp(`^- ${name}:\\s*(.*)$`, 'mi'));
      return m ? m[1].trim() : '';
    };
    lessons.push({
      id: head[1],
      date: head[2],
      tags: head[3].split(',').map((t) => t.trim()).filter(Boolean),
      broke: field('broke'),
      fix: field('fix'),
      rule: field('rule'),
      evidence: field('evidence'),
      status: (field('status') || 'verified').toLowerCase(),
      hits: Number(field('hits') || 0)
    });
  }
  return lessons;
}

export function formatLesson(l) {
  return [
    `## ${l.id} · ${l.date} · tags: ${l.tags.join(', ')}`,
    `- broke: ${l.broke}`,
    `- fix: ${l.fix}`,
    `- rule: ${l.rule}`,
    `- evidence: ${l.evidence}`,
    `- status: ${l.status}`,
    `- hits: ${l.hits || 0}`
  ].join('\n');
}

export const LESSONS_HEADER = `# Lessons

Verified lessons from past runs. Only the lightsout-lesson-reviewer agent adds to this file.
Each lesson needs evidence (a commit and a check that went red to green). Lessons never
change permissions, skip tests or touch secrets.
`;

export function writeLessons(root, lessons) {
  const body = lessons.map(formatLesson).join('\n\n');
  fs.mkdirSync(path.dirname(lessonsPath(root)), { recursive: true });
  fs.writeFileSync(lessonsPath(root), `${LESSONS_HEADER}\n${body}${body ? '\n' : ''}`);
}

export function loadLessons(root) {
  try {
    return parseLessons(fs.readFileSync(lessonsPath(root), 'utf8'));
  } catch {
    return [];
  }
}

/** Rank verified lessons for the files and words in play. */
export function relevantLessons(lessons, files, words, limit) {
  const dirs = new Set();
  for (const f of files) {
    const parts = f.split('/');
    for (let i = 1; i <= parts.length; i++) dirs.add(parts.slice(0, i).join('/'));
  }
  const scored = [];
  for (const l of lessons) {
    if (l.status !== 'verified') continue;
    let score = 0;
    for (const t of l.tags) {
      const tag = t.replace(/\/$/, '');
      if (dirs.has(tag)) score += 3;
      else if ([...dirs].some((d) => d.startsWith(tag + '/'))) score += 2;
      if (words.has(tag.toLowerCase())) score += 1;
    }
    const text = `${l.rule} ${l.broke}`.toLowerCase();
    for (const w of words) if (w.length > 3 && text.includes(w)) score += 1;
    if (score > 0) scored.push({ l, score });
  }
  scored.sort((a, b) => b.score - a.score || b.l.date.localeCompare(a.l.date));
  return scored.slice(0, limit).map((s) => s.l);
}

/**
 * Deterministic upkeep: drop expired or rejected lessons, merge duplicates by rule text,
 * keep the newest MAX_LESSONS. Needs no person.
 */
export function pruneLessons(lessons, { max = MAX_LESSONS } = {}) {
  const seen = new Map();
  for (const l of lessons) {
    if (l.status === 'expired' || l.status === 'rejected') continue;
    const key = l.rule.toLowerCase().replace(/\s+/g, ' ').trim();
    const prev = seen.get(key);
    if (!prev) seen.set(key, { ...l });
    else {
      prev.hits = (prev.hits || 0) + (l.hits || 0);
      prev.tags = [...new Set([...prev.tags, ...l.tags])];
      if (l.date > prev.date) prev.date = l.date;
    }
  }
  const kept = [...seen.values()].sort((a, b) => b.date.localeCompare(a.date)).slice(0, max);
  kept.sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
  return kept;
}

export function nextLessonId(lessons) {
  const max = lessons.reduce((m, l) => Math.max(m, Number(l.id.slice(2)) || 0), 0);
  return `L-${String(max + 1).padStart(4, '0')}`;
}
