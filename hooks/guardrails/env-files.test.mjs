import { test } from 'node:test';
import assert from 'node:assert/strict';
import { check, DEFAULT_CONFIG } from './guardrails.mjs';

// Strings only: nothing here opens a file, and every path is made up.
const run = (tool, command) => check(tool, { command }, { cwd: '/w', config: DEFAULT_CONFIG });

// What the Bash side is refused, beside the PowerShell way of doing the same.
const PAIRS = [
  ['cat .env', 'Get-Content -Path:.env'],
  ['cat .env other.txt', 'Get-Content .env,other.txt'],
  ['cat /made/up/.env', 'gc C:\\made\\up\\.ENV'],
  ['od -c .env', 'Format-Hex .env'],
  ['source .env', 'switch -File .env { default { $_ } }'],
  ['cat .env', 'Get-Content C:\\made\\up\\ops.env'],
  ['cat .env', '& {Get-Content .env}'],
  ['cp .env x.txt', 'cpi .env x.txt'],
  ['mv .env x.txt', 'mi .env x.txt'],
  ['mv .env x.txt', 'Rename-Item .env x.txt'],
  ['mv .env x.txt', 'ren .env x.txt'],
  ['cat .env', '[IO.StreamReader]::new(".env").ReadToEnd()'],
  ['cat .env', 'pwsh -Command "Get-Content -Path:.env"'],
];

test('PowerShell is refused the env-file reads Bash is', () => {
  for (const [bash, powershell] of PAIRS) {
    if (!bash.startsWith('cat /')) assert.ok(run('Bash', bash), bash);
    assert.ok(run('PowerShell', powershell), powershell);
  }
  assert.ok(run('Bash', 'pwsh -Command "Get-Content -Path:.env"'));
});

test('templates, code that mentions the environment, text bodies and other work pass', () => {
  for (const command of [
    'Get-Content .env.template', 'Get-Content .env.example', 'Select-String process.env src', 'Get-Content env.ts',
    'Get-ChildItem Env:', '$env:PORT = "3000"; npm start', 'Get-Content C:\\made\\up\\environment.md',
    'Get-Content x.ts | Select-String "s.env"', "$note = @'\nGet-Content -Path:.env is refused\n'@\nSet-Content note.md $note",
  ]) assert.equal(run('PowerShell', command), null, command);
  for (const command of ['cat > t.mjs <<\'EOF\'\nconst a = { env: s.env, x: deps.env };\nEOF', 'grep -n "deps.env" a.mjs', 'grep -r x . --exclude ".env*"']) {
    assert.equal(run('Bash', command), null, command);
  }
});
