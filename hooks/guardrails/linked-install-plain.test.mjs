// Linked installs: only plain text is taken as data; every other line is also read the plain way. The strings here are
// passed to the check function and never run. Run: node --test linked-install-plain.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { linkedInstall } from './guardrails.mjs';

const root = mkdtempSync(join(tmpdir(), 'linked-plain-')).replace(/\\/g, '/');
mkdirSync(`${root}/shared/node_modules`, { recursive: true });
mkdirSync(`${root}/linked`, { recursive: true });
writeFileSync(`${root}/linked/package.json`, '{}');
symlinkSync(`${root}/shared/node_modules`, `${root}/linked/node_modules`, 'junction');
const L = `${root}/linked`;

test('other lines are also read the plain way', () => {
  for (const c of ['echo "npm ci" | sh', "echo 'npm ci' > a.sh; sh a.sh", "x='npm ci'; $x", 'ssh host "npm ci"'])
    assert.ok(linkedInstall(c, L), c);
});

test('PowerShell lines with typographic quotes are read the plain way', () => {
  for (const c of ["echo 'a\u2019; npm ci; echo \u2018b'", 'Write-Output "a\u201D; npm ci; Write-Output \u201Cb"'])
    assert.ok(linkedInstall(c, L, 'PowerShell'), c);
});

test('a PowerShell line with a non-ASCII space is not exempted', () => {
  for (const space of ['\u00A0', '\u0085']) assert.ok(linkedInstall(`Write-Output${space}"a; npm ci"`, L, 'PowerShell'));
});

test('text that only mentions an install: allowed only when the earlier check allows it too', () => {
  assert.equal(linkedInstall('grep -E "npm (ci|install)" docs', L), null);
  for (const c of [
    'echo "a; npm ci"', "echo '$(npm ci)'", 'rg "a; npm ci" docs',
    'git commit -m "docs\n\nnever (npm ci) here"', 'git -C x commit -m "a; npm ci"',
  ]) assert.ok(linkedInstall(c, L), c);
  // PowerShell has no exemption
  for (const c of ['Write-Output "a; npm ci"', "$m = @'\nnpm ci\n'@\ngit commit -m $m"])
    assert.ok(linkedInstall(c, L, 'PowerShell'), c);
});
