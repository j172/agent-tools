// Linked installs: the earlier check and the newer one both count. The strings here are passed to the check
// functions and never run. Run: node --test linked-install-either.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { earlierCheck, either, linkedInstall } from './guardrails.mjs';

const root = mkdtempSync(join(tmpdir(), 'linked-either-')).replace(/\\/g, '/');
mkdirSync(`${root}/shared/node_modules`, { recursive: true });
mkdirSync(`${root}/linked`, { recursive: true });
writeFileSync(`${root}/linked/package.json`, '{}');
symlinkSync(`${root}/shared/node_modules`, `${root}/linked/node_modules`, 'junction');
mkdirSync(`${root}/none`, { recursive: true });
writeFileSync(`${root}/none/package.json`, '{}');
const L = `${root}/linked`, N = `${root}/none`, S = `${root}/shared`;

test('an error or a very long input in one check does not switch off the other', () => {
  const broken = () => { throw new RangeError('broken'); };
  assert.equal(either(broken, () => 'hit'), 'hit');
  assert.equal(either(() => 'hit', broken), 'hit');
  assert.equal(either(broken, broken), null);
  assert.ok(linkedInstall(`npm ci; echo ${'a "b" '.repeat(20000)}`, L));
});

test('every row of the test tables: what the earlier check refuses stays refused', () => {
  const names = { L, N, S, root, C: 'npm ci', b64: (s) => Buffer.from(s, 'utf16le').toString('base64'), unix: (p) => p.replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`) };
  const rows = ['linked-install.test.mjs', 'linked-install-quoting.test.mjs', 'linked-install-plain.test.mjs'].flatMap((file) => {
    const text = readFileSync(new URL(`./${file}`, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
    return [...text.matchAll(/for \((?:const d of \[[^\]]*\]\) for \()?const (?:c|space) of (\[[^]*?\])\)/g)]
      .flatMap((m) => Function(...Object.keys(names), `return ${m[1]}`)(...Object.values(names)));
  });
  assert.ok(rows.length > 100, `${rows.length} rows read`);
  for (const c of rows) for (const cwd of [L, N]) {
    if (!earlierCheck(c, cwd)) continue;
    for (const shell of ['Bash', 'PowerShell']) assert.ok(linkedInstall(c, cwd, shell), c);
  }
});
