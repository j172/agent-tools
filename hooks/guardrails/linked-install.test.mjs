// LINKED-INSTALL-01: package installs and recursive deletes must not run through a linked node_modules.
// Run: node --test linked-install.test.mjs   (makes its own folders and junctions in the temp folder)
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { check, linkedInstall } from './guardrails.mjs';

const HOOK = fileURLToPath(new URL('./guardrails.mjs', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'linked-install-')).replace(/\\/g, '/');
mkdirSync(`${root}/shared/node_modules/next`, { recursive: true });
writeFileSync(`${root}/shared/package.json`, '{}');
mkdirSync(`${root}/linked/src`, { recursive: true });
writeFileSync(`${root}/linked/package.json`, '{}');
symlinkSync(`${root}/shared/node_modules`, `${root}/linked/node_modules`, 'junction');
mkdirSync(`${root}/none`, { recursive: true });
writeFileSync(`${root}/none/package.json`, '{}');

const L = `${root}/linked`, S = `${root}/shared`, N = `${root}/none`;
const unix = (p) => p.replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`);

test('refused in a tree with a linked node_modules', () => {
  for (const c of [
    'npm ci', 'npm install', 'npm i', 'npm i left-pad', 'npm add x', 'npm prune', 'npm uninstall x', 'npm update', 'npm dedupe', 'npm audit fix', 'npm.cmd ci', 'npm rebuild',
    'npm ci --no-audit > log.txt 2>&1', 'npm --silent ci', 'git pull && npm ci', 'FOO=1 npm ci', 'rtk npm ci', 'timeout 600 npm ci', 'cmd /c npm ci', 'yarn', 'yarn install', 'pnpm install', 'bun install',
    'rm -rf node_modules', 'rm -r ./node_modules/', 'rm -rf node_modules/next', 'Remove-Item node_modules -Recurse -Force', 'cmd /c rmdir /s /q node_modules', 'npx rimraf node_modules',
  ]) assert.ok(linkedInstall(c, L), c);
  assert.ok(linkedInstall('npm ci', `${L}/src`), 'a subfolder of the tree');
});

test('refused from another folder when the command goes there', () => {
  for (const c of [`cd ${L} && npm ci`, `cd "${L}"; npm install`, `cd ${unix(L)} && npm ci`, `npm --prefix ${L} ci`, `npm ci --prefix=${L}`, `npm -C ${L} ci`, `Set-Location "${L}"; npm ci`, `(cd ${L} && npm ci)`, `cd ${root}\ncd linked\nnpm ci`, `rm -rf ${L}`, `rm -rf ${unix(L)}/node_modules`])
    assert.ok(linkedInstall(c, N), c);
});

test('allowed: a real node_modules, no node_modules, reading, dry runs, global tools, removing only the link', () => {
  for (const d of [S, N]) for (const c of ['npm ci', 'npm install', 'npm prune']) assert.equal(linkedInstall(c, d), null, `${d}: ${c}`);
  for (const c of [
    'npm run typecheck', 'npm run build', 'npm test', 'npm ls', 'npm outdated', 'npm audit', 'npm view next version', 'npm ci --dry-run', 'npm install --package-lock-only', 'npm install -g x', 'npx next build',
    'echo "npm ci"', 'grep -rn "npm ci" docs', 'git commit -m "docs: never run npm ci here"', 'cmd /c rmdir node_modules', `cmd /c rmdir ${L.replace(/\//g, '\\')}\\node_modules`, 'rm node_modules', 'rm -rf .next', 'ls node_modules', `cd ${S} && npm ci`, '',
  ]) assert.equal(linkedInstall(c, L), null, c);
});

test('through the hook: exit code 2 with a plain reason, and the shared packages stay', () => {
  const run = (command, tool_name = 'Bash') => spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ tool_name, tool_input: { command }, cwd: L }), encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: L } });
  for (const tool of ['Bash', 'PowerShell']) {
    const r = run('npm ci', tool);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /node_modules .*is a link/);
  }
  assert.equal(run('npm run typecheck').status, 0);
  assert.ok(existsSync(`${S}/node_modules/next`));
});

test('the older rules still answer as before', () => {
  assert.match(check('Bash', { command: 'git reset --hard' }, { cwd: N }), /discards work/);
  assert.equal(check('Bash', { command: 'git status' }, { cwd: N }), null);
  assert.equal(check('Bash', {}, {}), null);
});
