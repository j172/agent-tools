// LINKED-INSTALL-01, second round: mentions in quoted text and here-document bodies are not commands; commands inside a
// wrapper shell, a substitution or `git worktree remove` are. Run: node --test linked-install-quoting.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { linkedInstall } from './guardrails.mjs';

const root = mkdtempSync(join(tmpdir(), 'linked-quoting-')).replace(/\\/g, '/');
mkdirSync(`${root}/shared/node_modules`, { recursive: true });
mkdirSync(`${root}/linked`, { recursive: true });
writeFileSync(`${root}/linked/package.json`, '{}');
symlinkSync(`${root}/shared/node_modules`, `${root}/linked/node_modules`, 'junction');
mkdirSync(`${root}/none`, { recursive: true });
writeFileSync(`${root}/none/package.json`, '{}');
const L = `${root}/linked`, N = `${root}/none`;
const b64 = (s) => Buffer.from(s, 'utf16le').toString('base64');

test('a mention is not a command', () => {
  for (const c of [
    'echo "a; npm ci"', "echo 'x | npm ci'", 'git commit -m "docs\n\nnever (npm ci) here"', 'grep -E "npm (ci|install)" docs', 'grep "a\\|npm ci" x',
    'cat <<EOF > notes.md\nnpm ci\nEOF', "cat <<'EOF'\n$(npm ci)\nEOF\nls", 'cat <<-END\n\tnpm ci\n\tEND', 'ls # then; npm ci', "echo '$(npm ci)'",
    'bash -c "echo npm ci"', 'bash script.sh <<EOF\nnpm ci\nEOF',
  ]) assert.equal(linkedInstall(c, L), null, c);
  for (const c of ['Write-Output "a; npm ci"', "$m = @'\nnpm ci\n'@\ngit commit -m $m", 'Write-Output "C:\\x\\"; Write-Output ok', 'Write-Output "a `"; npm ci `" b"'])
    assert.equal(linkedInstall(c, L, 'PowerShell'), null, c);
});

test('a command inside a wrapper shell, a substitution or a fed shell is found', () => {
  for (const c of [
    'cmd /c "npm ci"', 'cmd //c "npm ci"', 'cmd /d /s /c "npm ci"', 'cmd /c "cd . && npm ci"', 'cmd /c "rmdir /s /q node_modules"',
    'powershell -Command "npm ci"', 'powershell -NoProfile -ExecutionPolicy Bypass -Command "npm ci"', 'pwsh -c "git status; npm ci"', 'powershell "npm ci"', `pwsh -EncodedCommand ${b64('npm ci')}`,
    'bash -c "npm ci"', "sh -lc 'npm ci'", 'eval "npm ci"', 'echo "$(npm ci)"', 'echo `npm ci`', 'x=$(npm ci)', 'echo "`npm ci`"',
    'bash <<EOF\nnpm ci\nEOF', "cat <<'EOF' | bash\nnpm ci\nEOF", 'bash <<< "npm ci"', 'cat <<EOF\n$(npm ci)\nEOF', 'cat <<EOF\nnpm ci',
    'echo "unbalanced; npm ci', 'if true; then npm ci; fi', 'echo a & npm ci', '"npm" ci', '"C:/Program Files/nodejs/npm.cmd" ci',
  ]) assert.ok(linkedInstall(c, L), c);
  for (const c of ['& npm ci', 'Invoke-Expression "npm ci"', 'cmd /c "npm ci"', '@"\n$(npm ci)\n"@ | Out-Null', "@'\nnpm ci\n'@ | pwsh -Command -", 'Write-Output "C:\\x\\"; npm ci', 'if ($true) { npm ci }'])
    assert.ok(linkedInstall(c, L, 'PowerShell'), c);
});

test('git worktree remove of a tree with a linked node_modules is refused', () => {
  for (const c of [`git worktree remove ${L}`, `git -C ${root} worktree remove --force linked`, `cd ${root} && git worktree remove linked`, `cmd /c "git worktree remove ${L}"`])
    assert.ok(linkedInstall(c, N), c);
  for (const c of [`git worktree remove ${N}`, `git worktree list`, `git worktree add ${L}-2`, `echo "git worktree remove ${L}"`])
    assert.equal(linkedInstall(c, N), null, c);
});
