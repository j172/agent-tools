// An error never lets a call through. The strings here are passed to the check functions or to the hook and never run.
// Run: node --test safety-net.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { check, DEFAULT_CONFIG, hookConfig, INTERNAL_ERROR } from './guardrails.mjs';

const HOOK = fileURLToPath(new URL('./guardrails.mjs', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'safety-net-')).replace(/\\/g, '/');
const project = (name, config) => {
  mkdirSync(`${root}/${name}/.agents`, { recursive: true });
  if (config !== undefined) writeFileSync(`${root}/${name}/.agents/guardrails.config.json`, config);
  return `${root}/${name}`;
};
const good = project('good', JSON.stringify({ project: 'x', checkoutRoots: [root] }));

const fail = () => { throw new RangeError('broken'); };
const hook = (input, dir = good) => spawnSync(process.execPath, [HOOK], { input, encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: dir } });
const call = (tool_name, tool_input, dir) => hook(JSON.stringify({ tool_name, tool_input, cwd: dir ?? good }), dir);

test('each inner check, made to fail on its own, refuses the call', () => {
  const rows = [
    ['Bash', { command: 'ls' }, ['earlier', 'video', 'browser', 'wiki', 'git', 'newer']],
    ['PowerShell', { command: 'Get-ChildItem' }, ['powershell']],
    ['Edit', { file_path: 'a.txt' }, ['forbidden', 'testEdit']],
    ['Read', { file_path: 'a.txt' }, ['read']],
  ];
  for (const [tool, input, names] of rows) {
    for (const name of names) {
      const reached = [];
      const probe = (at) => { reached.push(at); if (at === name) fail(); };
      assert.equal(check(tool, input, { cwd: good, config: DEFAULT_CONFIG, probe }), INTERNAL_ERROR, `${tool} ${name}`);
      assert.ok(reached.includes(name), `${tool} ${name} was not reached`);
    }
    assert.equal(check(tool, input, { cwd: good, config: DEFAULT_CONFIG }), null, `${tool} is allowed without a fault`);
  }
});

test('a fault in one rule does not hide what another rule finds', () => {
  const probe = (at) => { if (at === 'video' || at === 'browser') fail(); };
  assert.match(check('Bash', { command: 'git reset --hard' }, { cwd: good, config: DEFAULT_CONFIG, probe }), /discards work/);
});

test('an error anywhere else refuses the call too', () => {
  const config = { ...DEFAULT_CONFIG, get checkoutRoots() { return fail(); } };
  assert.equal(check('Bash', { command: 'ls' }, { cwd: good, config }), INTERNAL_ERROR);
});

test('more lines are answered, not dropped', () => {
  const x = (n) => `\u0001${n}\u0001`;
  for (const command of [`git reset --hard ${x(0)}`, `${x(7)}; git reset --hard`, `git push --force # ${x(99)}`, `cat <<EOF\nx\nEOF\ngit clean -fd ${x(5)}`]) {
    assert.ok(check('Bash', { command }, { cwd: good, config: DEFAULT_CONFIG }), JSON.stringify(command));
    assert.equal(call('Bash', { command }).status, 2, JSON.stringify(command));
  }
  assert.equal(check('Bash', { command: `echo ${x(3)}` }, { cwd: good, config: DEFAULT_CONFIG }), null);
});

test('unreadable input is refused with a plain text', () => {
  const inputs = ['', '{', 'null', '3', '{}', JSON.stringify({ tool_name: 'Bash' }), JSON.stringify({ tool_name: 'Bash', tool_input: {} }), JSON.stringify({ tool_name: 'Bash', tool_input: { command: 3 } }), JSON.stringify({ tool_name: 'Read', tool_input: 'x' })];
  for (const input of inputs) {
    const r = hook(input);
    assert.equal(r.status, 2, input);
    assert.equal(r.stderr, `${INTERNAL_ERROR}\n`, input);
  }
});

test('ordinary commands still pass', () => {
  for (const command of ['ls', 'git status', 'npm test', 'git push -u origin topic', 'cat README.md', 'node --test a.mjs']) assert.equal(call('Bash', { command }).status, 0, command);
  assert.equal(call('PowerShell', { command: 'Get-ChildItem' }).status, 0);
  assert.equal(call('Read', { file_path: 'README.md' }).status, 0);
  assert.equal(call('Edit', { file_path: `${good}/a.txt` }).status, 0);
});

test('a missing or broken config keeps the project rules on', () => {
  const dirs = [
    project('missing'), project('empty', ''), project('cut', '{"project":'), project('list', '[]'), project('nothing', 'null'),
    project('wrong-type', JSON.stringify({ checkoutRoots: 'x' })), project('bad-rule', JSON.stringify({ portRules: [{ dirPattern: '(', blockedPorts: [1], message: 'm' }] })),
  ];
  for (const dir of dirs) {
    assert.equal(hookConfig(dir).broken, true, dir);
    for (const command of ['git push origin main', 'gh pr merge 1']) {
      const r = call('Bash', { command }, dir);
      assert.equal(r.status, 2, `${dir}: ${command}`);
      assert.match(r.stderr, /config is missing or broken/);
    }
    assert.equal(call('Bash', { command: 'git status' }, dir).status, 0, dir);
  }
  assert.equal(hookConfig(good).broken, false);
});
