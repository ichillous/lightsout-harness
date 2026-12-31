// Shared by the build tests: run `build` with the scripted fake Claude in a fresh folder.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { build } from '../src/build.mjs';
import { fakeBuildSdk, readCalls } from './fixtures/fake-build.mjs';

export const gitOut = (dir, ...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
export const read = (dir, rel) => fs.readFileSync(path.join(dir, rel), 'utf8');
export const exists = (dir, rel) => fs.existsSync(path.join(dir, rel));
export const features = (dir) => JSON.parse(read(dir, '.lightsout/build/features.json')).features;
export const byId = (dir) => Object.fromEntries(features(dir).map((f) => [f.id, f]));
export const state = (dir) => JSON.parse(read(dir, '.lightsout/build/state.json'));
export const steps = (calls) => calls.map((c) => `${c.stage}${c.feature ? ` ${c.feature}` : ''}`);

/** A folder that does not exist yet, with a space in its name. */
export function newDir() {
  return path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lightsout-build-'))), 'my app');
}

export async function fakeBuild(scenario = {}, opts = {}) {
  const dir = opts.dir || newDir();
  const logs = [];
  const s = await build(opts.request ?? 'a notes app: write notes, list them, delete them', { dir, engine: 'sdk', sdkModule: fakeBuildSdk(scenario), start: false, log: (l) => logs.push(l), ...opts });
  return { dir: s.root || dir, s, logs, calls: readCalls(s.root || dir) };
}
