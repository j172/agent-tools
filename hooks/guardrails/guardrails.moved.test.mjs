// A test moved by hand stays locked: a test of the merge base that is gone stops further test edits.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, unlinkSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { normalizeConfig, testEditBlock } from './guardrails.mjs';

const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'testmoved-')));
after(() => rmSync(root, { recursive: true, force: true }));
const cfg = normalizeConfig({ checkoutRoots: [root], testEditDeny: true, escalateTo: 'SA' });
const git = (dir, ...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'core.autocrlf=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const put = (dir, rel, text) => { mkdirSync(dirname(join(dir, rel)), { recursive: true }); writeFileSync(join(dir, rel), text); };
const commit = (dir, msg) => { git(dir, 'add', '-A'); git(dir, 'commit', '-qm', msg); };
const toMain = (dir) => git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
const edit = (dir, rel, allow = '') => testEditBlock('Edit', { file_path: join(dir, rel) }, { projectDir: dir, cwd: dir, config: cfg, allowTestEdits: allow });

/** A repository on a feature branch with one test on origin/main. */
function makeRepo(name) {
  const dir = join(root, name);
  mkdirSync(dir);
  git(dir, 'init', '-q', '-b', 'work');
  put(dir, 'tests/old.test.ts', 'test one\nassert a\nassert b\nassert c\n');
  put(dir, 'src/a.ts', 'a\n');
  commit(dir, 'base');
  toMain(dir);
  return dir;
}

test('git mv, rewrite and commit does not free the test', () => {
  const dir = makeRepo('moved');
  git(dir, 'mv', 'tests/old.test.ts', 'tests/moved.test.ts');
  put(dir, 'tests/moved.test.ts', 'something else entirely\n');
  commit(dir, 'move and rewrite');
  assert.match(edit(dir, 'tests/moved.test.ts'), /gone .*tests\/old\.test\.ts/);
  assert.match(edit(dir, 'tests/another.test.ts'), /tests\/old\.test\.ts/);
});

test('a test removed only from the disk stops too', () => {
  const dir = makeRepo('unlinked');
  unlinkSync(join(dir, 'tests/old.test.ts'));
  assert.match(edit(dir, 'tests/new.test.ts'), /tests\/old\.test\.ts/);
});

test('a deletion with an allowance is free', () => {
  const dir = makeRepo('allowed');
  git(dir, 'rm', '-q', 'tests/old.test.ts');
  commit(dir, 'delete');
  assert.equal(edit(dir, 'tests/new.test.ts', 'tests/old.test.ts'), null);
});

test('an ordinary new test is free', () => {
  const dir = makeRepo('plain');
  put(dir, 'tests/new.test.ts', 'new\n');
  commit(dir, 'new');
  assert.equal(edit(dir, 'tests/new.test.ts'), null);
});

test('a branch behind main, where main has new tests, is free', () => {
  const dir = makeRepo('behind');
  git(dir, 'checkout', '-q', '-b', 'ahead');
  put(dir, 'tests/later.test.ts', 'later\n');
  commit(dir, 'later on main');
  toMain(dir);
  git(dir, 'checkout', '-q', 'work');
  assert.equal(edit(dir, 'tests/new.test.ts'), null);
});

test('when main removed a test after the branch point, the branch is judged by its merge base', () => {
  const dir = makeRepo('main-removed');
  git(dir, 'checkout', '-q', '-b', 'ahead');
  git(dir, 'rm', '-q', 'tests/old.test.ts');
  commit(dir, 'main removes');
  toMain(dir);
  git(dir, 'checkout', '-q', 'work');
  assert.equal(edit(dir, 'tests/new.test.ts'), null, 'the branch still has it');
  git(dir, 'rm', '-q', 'tests/old.test.ts');
  commit(dir, 'the branch removes it on its own');
  assert.match(edit(dir, 'tests/new.test.ts'), /tests\/old\.test\.ts/);
});

test('a rename that came with a merge of main is free, before and after the merge commit', () => {
  const dir = makeRepo('merge');
  git(dir, 'checkout', '-q', '-b', 'ahead');
  git(dir, 'mv', 'tests/old.test.ts', 'tests/renamed.test.ts');
  commit(dir, 'main renames');
  toMain(dir);
  git(dir, 'checkout', '-q', 'work');
  put(dir, 'src/a.ts', 'b\n');
  commit(dir, 'work');
  git(dir, 'merge', '-q', '--no-ff', '--no-commit', 'ahead');
  assert.equal(edit(dir, 'tests/new.test.ts'), null, 'merge not committed yet');
  commit(dir, 'merge main');
  assert.equal(edit(dir, 'tests/new.test.ts'), null);
});

test('a sparse checkout that leaves a test off the disk is free', () => {
  const dir = makeRepo('sparse');
  git(dir, 'sparse-checkout', 'set', '--no-cone', '/*', '!/tests/');
  assert.equal(edit(dir, 'tests/new.test.ts'), null);
});
