// The test-edit lock must ask git in the edited file's own checkout, not in the session's. Run: node --test test-lock-worktree.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { normalizeConfig, testEditBlock } from './guardrails.mjs';

const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'test-lock-'))).replace(/\\/g, '/');
const own = `${root}/own`;
const other = `${root}/other`;
const git = (...args) => assert.equal(spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd: own }).status, 0, args.join(' '));
mkdirSync(`${own}/tests`, { recursive: true });
git('init', '-q');
writeFileSync(`${own}/tests/old.test.mjs`, '// tracked\n');
git('add', '.');
git('commit', '-q', '-m', 'init');
git('worktree', 'add', '-q', '-b', 'side', other);
test.after(() => rmSync(root, { recursive: true, force: true }));

const config = normalizeConfig({ project: 'demo', checkoutRoots: [root], escalateTo: 'the lead', testEditDeny: true });
const edit = (file) => testEditBlock('Edit', { file_path: file }, { projectDir: own, config, allowTestEdits: '' });

test('a tracked test is locked in the session checkout and in another one', () => {
  assert.match(String(edit(`${own}/tests/old.test.mjs`)), /existing test file/);
  assert.match(String(edit(`${other}/tests/old.test.mjs`)), /existing test file/);
});

test('a tracked test stays locked when its folder has been removed', () => {
  rmSync(`${other}/tests`, { recursive: true });
  assert.match(String(edit(`${other}/tests/old.test.mjs`)), /existing test file/);
});

test('a new test file is allowed, also in a folder that does not exist yet', () => {
  assert.equal(edit(`${other}/tests/new.test.mjs`), null);
  assert.equal(edit(`${own}/pkg/tests/new.test.mjs`), null);
  assert.equal(edit(`${root}/plain/tests/new.test.mjs`), null);
});
