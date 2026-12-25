// The test lock against real throw-away repositories: a test is existing once it is on origin/main.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, unlinkSync, symlinkSync, realpathSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeConfig, testEditBlock, testEditNote } from './guardrails.mjs';

let root, repo, cfg;
const git = (dir, ...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'core.autocrlf=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const put = (dir, rel, text) => { mkdirSync(dirname(join(dir, rel)), { recursive: true }); writeFileSync(join(dir, rel), text); };
const commit = (dir, msg) => { git(dir, 'add', '-A'); git(dir, 'commit', '-qm', msg); };
const toMain = (dir) => git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
const body = (name) => `test('${name}', () => {\n  assert.equal(1, 1);\n  assert.equal(2, 2);\n  assert.equal(3, 3);\n});\n`;
const ctx = (dir = repo, extra = {}) => ({ projectDir: dir, cwd: dir, config: cfg, allowTestEdits: '', ...extra });
const edit = (file, c = ctx()) => testEditBlock('Edit', { file_path: file }, c);
const note = (file, c = ctx()) => testEditNote('Edit', { file_path: file }, c);

/** A repository on a feature branch with two tests on origin/main. */
function makeRepo(name) {
  const dir = join(root, name);
  mkdirSync(dir);
  git(dir, 'init', '-q', '-b', 'work');
  put(dir, 'tests/old.test.ts', body('old'));
  put(dir, 'src/deep/thing.spec.jsx', body('spec'));
  commit(dir, 'base');
  toMain(dir);
  return dir;
}

before(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'testlock-')));
  cfg = normalizeConfig({ checkoutRoots: [root], testEditDeny: true, escalateTo: 'SA' });
  repo = makeRepo('main-repo');
});
after(() => rmSync(root, { recursive: true, force: true }));

test('a test on origin/main is locked, in any folder, by Windows or Unix path', () => {
  assert.match(edit(join(repo, 'tests/old.test.ts')), /existing test/);
  assert.match(edit(join(repo, 'tests/old.test.ts').replace(/\\/g, '/')), /existing test/);
  assert.match(edit(join(repo, 'src/deep/thing.spec.jsx')), /existing test/);
  assert.match(edit('tests/old.test.ts'), /existing test/);
  assert.match(edit(`${repo}/src/deep/../../tests/old.test.ts`), /existing test/);
});

test('case does not unlock it on Windows', { skip: process.platform !== 'win32' }, () => {
  assert.match(edit(join(repo, 'TESTS/OLD.TEST.TS')), /existing test/);
});

test('a new test is free; correcting it prints its name; creating it prints nothing', () => {
  const file = join(repo, 'tests/new.test.ts');
  assert.equal(edit(file), null);
  assert.equal(note(file), null);
  put(repo, 'tests/new.test.ts', body('new one'));
  assert.equal(edit(file), null);
  assert.match(note(file), /new test corrected, name it in the report: .*new\.test\.ts/);
  commit(repo, 'new test on the branch');
  assert.equal(edit(file), null, 'committed on the branch is still new');
  assert.equal(note(join(repo, 'tests/old.test.ts')), null);
});

test('the same file is locked once it is on origin/main', () => {
  const dir = makeRepo('merged');
  put(dir, 'tests/later.test.ts', body('later'));
  commit(dir, 'later');
  assert.equal(edit(join(dir, 'tests/later.test.ts'), ctx(dir)), null);
  toMain(dir);
  assert.match(edit(join(dir, 'tests/later.test.ts'), ctx(dir)), /existing test/);
});

test('without a readable origin/main a test in a repository counts as existing', () => {
  const dir = makeRepo('no-main');
  git(dir, 'update-ref', '-d', 'refs/remotes/origin/main');
  assert.match(edit(join(dir, 'tests/old.test.ts'), ctx(dir)), /cannot tell/);
  assert.match(edit(join(dir, 'tests/brand-new.test.ts'), ctx(dir)), /cannot tell/);
});

test('a test file outside any repository is free', () => {
  put(root, 'plain/a.test.js', body('a'));
  assert.equal(edit(join(root, 'plain/a.test.js'), ctx(join(root, 'plain'))), null);
});

test('a branch behind origin/main: a colleague\'s test that reached main is locked even with an own version here', () => {
  const dir = makeRepo('behind');
  git(dir, 'checkout', '-q', '-b', 'colleague');
  put(dir, 'tests/theirs.test.ts', body('theirs'));
  commit(dir, 'theirs');
  toMain(dir);
  git(dir, 'checkout', '-q', 'work');
  assert.match(edit(join(dir, 'tests/theirs.test.ts'), ctx(dir)), /existing test/, 'not here at all');
  put(dir, 'tests/theirs.test.ts', body('my own version'));
  assert.match(edit(join(dir, 'tests/theirs.test.ts'), ctx(dir)), /existing test/);
});

test('a renamed, moved or copied test of main stays locked; one deleted here does too', () => {
  const staged = makeRepo('renamed-staged');
  git(staged, 'mv', 'tests/old.test.ts', 'tests/renamed.test.ts');
  assert.match(edit(join(staged, 'tests/renamed.test.ts'), ctx(staged)), /renamed or copied/);
  assert.match(edit(join(staged, 'tests/old.test.ts'), ctx(staged)), /existing test/);

  const committed = makeRepo('renamed-committed');
  git(committed, 'mv', 'tests/old.test.ts', 'tests/moved.test.ts');
  put(committed, 'tests/moved.test.ts', `${body('old')}// one more line\n`);
  commit(committed, 'move and change');
  assert.match(edit(join(committed, 'tests/moved.test.ts'), ctx(committed)), /renamed or copied/);

  const byHand = makeRepo('copied');
  copyFileSync(join(byHand, 'tests/old.test.ts'), join(byHand, 'tests/copy.test.ts'));
  assert.match(edit(join(byHand, 'tests/copy.test.ts'), ctx(byHand)), /renamed or copied/);
  unlinkSync(join(byHand, 'tests/old.test.ts'));
  assert.match(edit(join(byHand, 'tests/old.test.ts'), ctx(byHand)), /existing test/);
});

test('a link to the folder and another worktree of the same repository are followed', () => {
  const link = join(root, 'link-to-tests');
  symlinkSync(join(repo, 'tests'), link, 'junction');
  assert.match(edit(join(link, 'old.test.ts'), ctx(repo)), /existing test/);
  const other = join(root, 'other-worktree');
  git(repo, 'worktree', 'add', '-q', other, '-b', 'other');
  assert.match(edit(join(other, 'tests/old.test.ts'), ctx(repo)), /existing test/);
  assert.equal(edit(join(other, 'tests/another-new.test.ts'), ctx(repo)), null);
});

test('the listed files stay allowed, and nothing changes when the rule is off', () => {
  const file = join(repo, 'tests/old.test.ts');
  assert.equal(edit(file, ctx(repo, { allowTestEdits: 'tests/old.test.ts' })), null);
  assert.equal(edit(file, ctx(repo, { config: { ...cfg, testEditDeny: false } })), null);
});

test('the hook blocks with exit 2 and prints the note for a corrected new test without deciding permission', () => {
  const dir = makeRepo('hook');
  put(dir, '.agents/guardrails.config.json', JSON.stringify({ checkoutRoots: [root], testEditDeny: true }));
  put(dir, 'tests/mine.test.ts', body('mine'));
  const run = (file) => spawnSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'guardrails.mjs')], {
    encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: dir, CLAUDE_ALLOW_TEST_EDITS: '' },
    input: JSON.stringify({ tool_name: 'Edit', tool_input: { file_path: join(dir, file) }, cwd: dir }),
  });
  assert.equal(run('tests/old.test.ts').status, 2);
  const ok = run('tests/mine.test.ts');
  assert.equal(ok.status, 0);
  const out = JSON.parse(ok.stdout);
  assert.match(out.systemMessage, /new test corrected/);
  assert.equal(out.hookSpecificOutput.hookEventName, 'PreToolUse');
  assert.equal(out.hookSpecificOutput.permissionDecision, undefined);
});
