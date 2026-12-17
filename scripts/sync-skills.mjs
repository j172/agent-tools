#!/usr/bin/env node
// Copy the canonical skills from this repo's skills/ folder into a project's skills folder,
// and report drift. Dependency-free (Node 18+). Dry run by default.
//
//   node scripts/sync-skills.mjs --target <project>/.agents/skills [--only a,b] [--apply] [--prune-report]
//
// Per skill the report says: same, drift (files that differ, only here, only in target), missing (not in
// target yet) or extra (in target only, so project-specific and left alone).
// --apply copies canonical files over the target. A target skill's PROJECT.md is the project's own
// config and is never overwritten or removed. Line endings are ignored when comparing.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SKIP_FILES = new Set(['PROJECT.md']);
const SKIP_DIRS = new Set(['.git', 'node_modules']);
const here = path.dirname(fileURLToPath(import.meta.url));
const CANON = path.resolve(here, '..', 'skills');

export function parseArgs(argv) {
  const out = { target: '', only: null, apply: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--target') out.target = argv[++i] ?? '';
    else if (a === '--only') out.only = new Set((argv[++i] ?? '').split(',').filter(Boolean));
    else if (a === '--apply') out.apply = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  return out;
}

function listFiles(dir, base = dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) out.push(...listFiles(path.join(dir, e.name), base));
    } else if (!SKIP_FILES.has(e.name)) {
      out.push(path.relative(base, path.join(dir, e.name)).split(path.sep).join('/'));
    }
  }
  return out.sort();
}

function norm(file) {
  return fs.readFileSync(file).toString('utf8').replace(/\r\n/g, '\n');
}

/** Compare one skill folder. Returns {status, differs, onlyCanon, onlyTarget}. */
export function compareSkill(canonDir, targetDir) {
  if (!fs.existsSync(targetDir)) return { status: 'missing', differs: [], onlyCanon: listFiles(canonDir), onlyTarget: [] };
  const c = listFiles(canonDir);
  const t = listFiles(targetDir);
  const tSet = new Set(t);
  const cSet = new Set(c);
  const onlyCanon = c.filter((f) => !tSet.has(f));
  const onlyTarget = t.filter((f) => !cSet.has(f));
  const differs = c.filter((f) => tSet.has(f) && norm(path.join(canonDir, f)) !== norm(path.join(targetDir, f)));
  const status = differs.length || onlyCanon.length ? 'drift' : 'same';
  return { status, differs, onlyCanon, onlyTarget };
}

export function sync({ canon = CANON, target, only = null, apply = false }) {
  if (!target) throw new Error('--target <skills folder> is required');
  const names = fs
    .readdirSync(canon, { withFileTypes: true })
    .filter((e) => e.isDirectory() && (!only || only.has(e.name)))
    .map((e) => e.name)
    .sort();
  const report = [];
  for (const name of names) {
    const r = compareSkill(path.join(canon, name), path.join(target, name));
    report.push({ name, ...r });
    if (apply && r.status !== 'same') {
      for (const f of [...r.differs, ...r.onlyCanon]) {
        const dest = path.join(target, name, f);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(path.join(canon, name, f), dest);
      }
    }
  }
  const canonSet = new Set(fs.readdirSync(canon, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name));
  const extra = fs.existsSync(target)
    ? fs.readdirSync(target, { withFileTypes: true }).filter((e) => e.isDirectory() && !canonSet.has(e.name)).map((e) => e.name).sort()
    : [];
  return { report, extra };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const { report, extra } = sync({ target: args.target, only: args.only, apply: args.apply });
  for (const r of report) {
    const bits = [];
    if (r.differs.length) bits.push(`differs: ${r.differs.join(', ')}`);
    if (r.onlyCanon.length && r.status !== 'missing') bits.push(`only canonical: ${r.onlyCanon.join(', ')}`);
    if (r.onlyTarget.length) bits.push(`only in target (kept): ${r.onlyTarget.join(', ')}`);
    console.log(`${r.status.padEnd(7)} ${r.name}${bits.length ? '  ' + bits.join('; ') : ''}`);
  }
  if (extra.length) console.log(`\nproject-only skills (left alone): ${extra.join(', ')}`);
  const drift = report.filter((r) => r.status !== 'same').length;
  console.log(`\n${report.length} canonical skills, ${drift} not in sync${args.apply ? ' (applied)' : ' (dry run; use --apply to copy)'}`);
  process.exitCode = drift && !args.apply ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
