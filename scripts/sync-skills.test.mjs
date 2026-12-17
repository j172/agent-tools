import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { compareSkill, sync, parseArgs } from './sync-skills.mjs';

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'sync-skills-'));
}
function put(root, rel, text) {
  const f = path.join(root, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
}

test('same ignoring line endings, drift on different text, missing when absent', () => {
  const canon = tmp();
  const target = tmp();
  put(canon, 'a/SKILL.md', 'one\ntwo\n');
  put(target, 'a/SKILL.md', 'one\r\ntwo\r\n');
  put(canon, 'b/SKILL.md', 'new\n');
  put(target, 'b/SKILL.md', 'old\n');
  put(canon, 'c/SKILL.md', 'x\n');
  const { report } = sync({ canon, target });
  const by = Object.fromEntries(report.map((r) => [r.name, r.status]));
  assert.deepEqual(by, { a: 'same', b: 'drift', c: 'missing' });
});

test('dry run changes nothing; apply copies and keeps PROJECT.md and project-only skills', () => {
  const canon = tmp();
  const target = tmp();
  put(canon, 'b/SKILL.md', 'new\n');
  put(canon, 'b/PROJECT.example.md', 'example\n');
  put(target, 'b/SKILL.md', 'old\n');
  put(target, 'b/PROJECT.md', 'mine\n');
  put(target, 'local-only/SKILL.md', 'keep\n');
  sync({ canon, target });
  assert.equal(fs.readFileSync(path.join(target, 'b/SKILL.md'), 'utf8'), 'old\n');
  const { extra } = sync({ canon, target, apply: true });
  assert.equal(fs.readFileSync(path.join(target, 'b/SKILL.md'), 'utf8'), 'new\n');
  assert.equal(fs.readFileSync(path.join(target, 'b/PROJECT.example.md'), 'utf8'), 'example\n');
  assert.equal(fs.readFileSync(path.join(target, 'b/PROJECT.md'), 'utf8'), 'mine\n');
  assert.deepEqual(extra, ['local-only']);
});

test('--only limits the skills and a second run is clean', () => {
  const canon = tmp();
  const target = tmp();
  put(canon, 'a/SKILL.md', '1\n');
  put(canon, 'b/SKILL.md', '2\n');
  const { report } = sync({ canon, target, only: new Set(['a']), apply: true });
  assert.deepEqual(report.map((r) => r.name), ['a']);
  assert.equal(sync({ canon, target, only: new Set(['a']) }).report[0].status, 'same');
  assert.equal(fs.existsSync(path.join(target, 'b')), false);
});

test('compareSkill lists files only on one side', () => {
  const canon = tmp();
  const target = tmp();
  put(canon, 'SKILL.md', 's\n');
  put(canon, 'extra.md', 'e\n');
  put(target, 'SKILL.md', 's\n');
  put(target, 'mine.md', 'm\n');
  const r = compareSkill(canon, target);
  assert.equal(r.status, 'drift');
  assert.deepEqual(r.onlyCanon, ['extra.md']);
  assert.deepEqual(r.onlyTarget, ['mine.md']);
});

test('parseArgs rejects unknown flags', () => {
  assert.throws(() => parseArgs(['--nope']));
  assert.equal(parseArgs(['--target', 'x', '--apply']).apply, true);
});
