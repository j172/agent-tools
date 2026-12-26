import { test } from 'node:test';
import assert from 'node:assert/strict';
import { check, loadConfig, normalizeConfig, DEFAULT_CONFIG, stopCheck, testEditBlock, forbiddenPathBlock } from './guardrails.mjs';

const cfg = normalizeConfig({
  checkoutRoots: ['c:/work/p-wt'],
  pushProtectedAllowedDirs: ['sa'],
  mergeAllowedDirs: ['sa'],
  escalateTo: 'SA',
  forbiddenPaths: ['.agents/hooks/', 'package.json'],
  forbiddenPathsExemptDirs: ['sa'],
  testEditDeny: true,
  portRules: [{ dirPattern: '^pg3', blockedPorts: [3300], message: 'no 3300' }],
  stopGate: true,
});
const at = (d) => ({ projectDir: `C:\\work\\p-wt\\${d}`, config: cfg });
const bash = (command, ctx = at('pg1')) => check('Bash', { command }, ctx);

test('global rules apply without any config', () => {
  const ctx = { projectDir: 'C:/anywhere/x', config: DEFAULT_CONFIG };
  for (const c of ['git reset --hard', 'git clean -fd', 'git push -f origin x', 'git branch -D x', 'git checkout .', 'git switch -f x', 'git worktree remove --force y', 'cat .env', 'node --env-file=.env x.mjs'])
    assert.ok(bash(c, ctx), c);
  for (const c of ['git status', 'git push origin feat/x', 'git clean -n', 'cat .env.example', 'git push origin main', 'gh pr merge 5'])
    assert.equal(bash(c, ctx), null, c);
});

test('checkout of named paths below .scratch/ passes; every wider checkout stays refused', () => {
  for (const c of [
    'git checkout -- .scratch/a/issues/01.md',
    'git checkout origin/main -- .scratch/a/01.md .scratch/b-2/02.md',
    'git -C C:/work/p-wt/pg1 checkout origin/main -- .scratch/a',
    'git checkout -- .scratch/a/01.md && git status',
    'git checkout -- .scratch/a/01.md\ngit status',
  ]) assert.equal(bash(c), null, c);
  for (const c of [
    'git checkout .', 'git checkout -- .', 'git checkout -- . .scratch/a', 'git checkout -- .scratch/a .', 'git checkout origin/main -- .',
    'git checkout -- ./', 'git checkout -- ./src', 'git checkout -- ..', 'git checkout -- .github/x.yml', 'git checkout -- .scratch/a .github/x.yml',
    'git checkout -- .scratch', 'git checkout -- .scratch/', 'git checkout -- .scratch/.', 'git checkout -- .scratch//', 'git checkout -- .scratch/*',
    'git checkout -- .scratch/..', 'git checkout -- .scratch/a/../..', 'git checkout -- .scratch/../src', 'git checkout -- .scratchy/a', 'git checkout -- .scratch/a$(x)',
    'git checkout -f -- .scratch/a', 'git checkout --force -- .scratch/a', 'git checkout -- .scratch/a && git checkout .', 'git checkout -- .scratch/a\ngit checkout -- .',
    'git checkout -- .scratch/a &>x .', 'git checkout -- .scratch/a >x .', 'git checkout -- .scratch/a 2>&1 .', // a redirect does not end the command (SA4)
    'git restore .',
  ]) assert.ok(bash(c), c);
});

test('a redirect inside a command hides nothing behind it, and bundled short force flags count', () => {
  for (const c of [
    'git checkout &>x .', 'git checkout 2>&1 .', 'git checkout >&x .', 'git checkout >|x .', 'git restore &>x .', 'git reset &>x --hard', 'git clean 2>&1 -fd',
    'git push &>x --force', 'git push 2>&1 origin main', 'git push origin main>&2', 'git branch &>>x -D y', 'git worktree remove 2>&1 --force y', 'git switch &>x -f y',
    'git checkout -qf x', 'git checkout -qf -- .scratch/a', 'git checkout -fq -- .scratch/a', 'git switch -qf x',
  ]) assert.ok(bash(c), c);
  for (const c of [
    'git status 2>&1 | tail -5', 'git push origin feat/x 2>&1 | tail -f', 'git push origin main2 2>&1', 'git checkout feat/x &>log && node -f .', 'git checkout -b feat/x origin/main 2>&1',
    'git checkout -q feat/x', 'git switch -c feat/x 2>&1', 'git clean -n 2>&1', 'git worktree remove ../x 2>&1 | cat',
  ]) assert.equal(bash(c), null, c);
});

test('a line end ends a command, but not inside quotes or after a continuation sign', () => {
  for (const c of [
    'git checkout -q feat/x\nrm -rf .next', 'git checkout feat/x\r\ntar -xzf a.tgz', 'git checkout feat/x 2>&1\nls .', 'git push origin feat/x 2>&1\ntail -f log',
    'git push -u origin feat/x 2>&1\ngh pr create --base main --fill', 'git commit -m "a\nb"\ngit push origin feat/x\ntail -f log',
  ]) assert.equal(bash(c), null, c);
  for (const c of [
    'git push origin feat/x \\\n  --force', 'git push origin feat/x `\n  --force', 'git checkout \\\r\n .', 'git push -o "a\nb" --force', "git push -o 'a\nb' origin main",
    'git status\ngit checkout .', 'git status\ngit reset --hard', 'echo hi\ncat .env', 'git commit -m "a\nb"\ngit push -f',
  ]) assert.ok(bash(c), c);
});

test('push to a protected branch and PR merge: blocked except allowed dirs, only inside a configured checkout', () => {
  for (const c of ['git push origin main', 'git push origin HEAD:main', 'git push --all', 'gh pr merge 5', 'gh api repos/o/r/pulls/5/merge -X PUT'])
    assert.ok(bash(c), c);
  assert.equal(bash('git push origin main', at('sa')), null);
  assert.equal(bash('gh pr merge 5', at('sa')), null);
  assert.equal(bash('git push origin feat/main-menu'), null);
  assert.equal(bash('git push origin main', { projectDir: 'C:/other/pg1', config: cfg }), null);
  assert.ok(bash('git push -f origin sa-x', at('sa')), 'force push is blocked for everyone');
});

test('port rule only for matching worktree names', () => {
  assert.ok(bash('npm run dev -- --port 3300', at('pg3')));
  assert.equal(bash('npm run dev -- --port 3381', at('pg3')), null);
  assert.equal(bash('npm run dev -- --port 3300', at('pg1')), null);
});

test('forbidden paths: exact file or directory prefix, exempt dirs, outside project untouched', () => {
  const edit = (file, d) => check('Edit', { file_path: file }, at(d));
  assert.ok(edit('C:/work/p-wt/pg1/.agents/hooks/guardrails.mjs', 'pg1'));
  assert.ok(edit('C:\\work\\p-wt\\pg1\\package.json', 'pg1'));
  assert.equal(edit('C:/work/p-wt/pg1/src/package.json', 'pg1'), null);
  assert.equal(edit('C:/work/p-wt/sa/.agents/hooks/x.mjs', 'sa'), null);
  assert.equal(forbiddenPathBlock('Edit', { file_path: 'C:/work/p-wt/pg1/package.json' }, { projectDir: 'C:/other/pg1', config: cfg }), null);
  assert.equal(forbiddenPathBlock('Read', { file_path: 'C:/work/p-wt/pg1/package.json' }, at('pg1')), null);
});

test('test-edit deny: tracked unlisted denied; listed, untracked, other files allowed; off by config', () => {
  const ctx = (extra = {}) => ({ ...at('pg1'), isTracked: () => true, ...extra });
  const f = 'C:/work/p-wt/pg1/tests/a.test.ts';
  assert.ok(testEditBlock('Edit', { file_path: f }, ctx()));
  assert.equal(testEditBlock('Edit', { file_path: f }, ctx({ allowTestEdits: 'tests/a.test.ts' })), null);
  assert.ok(testEditBlock('Edit', { file_path: f }, ctx({ allowTestEdits: 'tests/b.test.ts' })));
  assert.equal(testEditBlock('Edit', { file_path: f }, ctx({ isTracked: () => false })), null);
  assert.equal(testEditBlock('Edit', { file_path: 'C:/work/p-wt/pg1/src/a.ts' }, ctx()), null);
  assert.equal(testEditBlock('Edit', { file_path: f }, { ...ctx(), config: { ...cfg, testEditDeny: false } }), null);
  assert.match(testEditBlock('Edit', { file_path: f }, ctx()), /CLAUDE_ALLOW_TEST_EDITS/);
});

test('config loading: missing, invalid and wrong-typed files fall back safely', () => {
  assert.deepEqual(loadConfig('C:/nope'), { ...DEFAULT_CONFIG });
  assert.deepEqual(loadConfig('x', { read: () => '{bad' }), { ...DEFAULT_CONFIG });
  const n = normalizeConfig({ checkoutRoots: 'x', stopGate: 'yes', portRules: [{ dirPattern: 1 }], escalateTo: 'Z' });
  assert.deepEqual(n.checkoutRoots, []);
  assert.equal(n.stopGate, false);
  assert.deepEqual(n.portRules, []);
  assert.equal(n.escalateTo, 'Z');
});

test('stop gate: off by config, off outside project, blocks on red changed test, budget lets go', () => {
  const base = { projectDir: 'C:/work/p-wt/pg1', config: cfg };
  let count = 0;
  const deps = {
    env: {}, exists: () => true, changed: () => ['tests/a.test.ts'],
    run: () => ({ status: 1, out: 'boom', unrunnable: false }),
    readCount: () => count, writeCount: (n) => { count = n; },
  };
  assert.equal(stopCheck({ ...base, config: { ...cfg, stopGate: false } }, deps), null);
  assert.equal(stopCheck({ projectDir: 'C:/other/x', config: cfg }, deps), null);
  assert.match(stopCheck(base, deps), /attempt 1\/3/);
  assert.match(stopCheck(base, deps), /attempt 2\/3/);
  assert.match(stopCheck(base, deps), /attempt 3\/3/);
  assert.equal(stopCheck(base, deps), null);
  assert.equal(stopCheck(base, { ...deps, env: { CI: '1' } }), null);
  assert.equal(stopCheck(base, { ...deps, run: () => ({ status: 1, out: 'x', unrunnable: true }) }), null);
});
