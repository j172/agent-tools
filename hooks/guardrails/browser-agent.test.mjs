import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { check, DEFAULT_CONFIG, normalizeConfig } from './guardrails.mjs';

const config = { ...DEFAULT_CONFIG, ownHosts: ['shop.example.net'] };
const run = (command, tool = 'Bash', extra = {}) => check(tool, { command }, { cwd: '/w', config, ...extra });
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36';
const refused = /may not pretend to be a browser.*data-research-bot\/1\.0.*use another source/;

test('a browser agent to a host that is not ours is refused', () => {
  for (const c of [
    `curl -s -A "${UA}" https://example.org/a`,
    'curl -sLA "Mozilla/5.0" https://example.org/',
    'curl -A Mozilla/5.0 example.org',
    'curl -H "User-Agent: Mozilla/5.0" https://example.org',
    'curl.exe --user-agent="Chrome/120.0" https://example.org',
    'wget -U "Mozilla/5.0" https://example.org/f',
    'wget --user-agent="Mozilla/5.0" https://example.org/f',
    'curl -A "Mozilla/5.0" "$URL"',
    'UA="Mozilla/5.0"; curl -sA "$UA" https://example.org',
    'export UA="Mozilla/5.0" && for u in a b; do curl -A "${UA}" "https://example.org/$u"; done',
    'h="User-Agent: Mozilla/5.0"; curl -H "$h" https://example.org',
    "node -e \"fetch('https://example.org',{headers:{'user-agent':'Mozilla/5.0'}})\"",
    "python - <<'EOF'\nimport requests\nrequests.get('https://example.org', headers={'User-Agent': 'Mozilla/5.0'})\nEOF",
    "python -c \"import urllib.request as u; u.Request(url, headers={'User-Agent': 'Mozilla/5.0'})\"",
    'bash -c "curl -A Mozilla/5.0 https://example.org"',
    "node remote.mjs 'curl -s -A \"Mozilla/5.0\" https://example.org'",
    "python -c \"import subprocess; subprocess.run(['curl','-sA','Mozilla/5.0','https://example.org'])\"",
    'echo https://example.org | xargs curl -A "Mozilla/5.0"',
    'ls "$(git rev-parse --git-common-dir)/hooks"; S="x"; curl -A "Mozilla/5.0" -o "$S/a" "https://example.org/a?id=1"',
    'curl -A "Mozilla/5.0" https://shop.example.net.evil.org/',
    'curl -A "Mozilla/5.0" https://shop.example.net/a https://example.org/b',
    'curl -A "Mozilla/5.0" -e x -H "Referer: https://shop.example.net/" https://example.org',
    'curl -A "Mozilla/5.0 (compatible; bot/1; +http://www.example.com/bot)" https://example.org',
    'npx playwright screenshot --user-agent "Mozilla/5.0" https://example.org a.png',
    'yt-dlp --user-agent "Mozilla/5.0" https://example.org/v',
  ]) assert.match(run(c) ?? '', refused, c);
  for (const c of [
    `Invoke-WebRequest -Uri https://example.org -UserAgent "${UA}"`,
    "iwr https://example.org -Headers @{ 'User-Agent' = 'Mozilla/5.0' }",
    "$h = @{ 'User-Agent' = 'Mozilla/5.0' }; Invoke-RestMethod https://example.org -Headers $h",
    "$h = @{ 'User-Agent' = 'Mozilla/5.0' }\nirm @h -Uri https://example.org",
    '$ua = "Mozilla/5.0"; iwr $url -UserAgent $ua',
    'irm https://example.org -UserAgent ([Microsoft.PowerShell.Commands.PSUserAgent]::Chrome)',
    "$wc = New-Object Net.WebClient; $wc.Headers.Add('User-Agent', 'Mozilla/5.0'); $wc.DownloadString('https://example.org')",
    'pwsh -Command "iwr https://example.org -UserAgent Mozilla/5.0"',
  ]) assert.match(run(c, 'PowerShell') ?? '', refused, c);
});

test('a loop variable, and a script written and run by the same command, are found', () => {
  const body = "const B = 'Mozilla/5.0';\nawait fetch('https://example.org', { headers: { 'user-agent': B } });";
  for (const c of [
    'for ua in "data-research-bot/1.0" "Mozilla/5.0"; do curl -A "$ua" https://example.org; done',
    `cat > "$TEMP/x.mjs" <<'EOF'\n${body}\nEOF\nnode "$TEMP/x.mjs"`,
    `cat <<'EOF' > x.mjs\n${body}\nEOF\nnode "$(cygpath -w x.mjs)"`,
  ]) assert.match(run(c) ?? '', refused, c);
  for (const c of [
    `cat > x.mjs <<'EOF'\n${body}\nEOF\ngit add x.mjs`,
    `cat > tests/x.test.mjs <<'EOF'\n${body}\nEOF\nnode tests/x.test.mjs`,
    `cat > x.mjs <<'EOF'\n${body.replaceAll('example.org', 'shop.example.net')}\nEOF\nnode x.mjs`,
  ]) assert.equal(run(c), null, c);
});

test('the honest agent, our own hosts, and texts that only mention a browser agent pass', () => {
  for (const c of [
    'curl -A "data-research-bot/1.0" https://example.org',
    'curl -H "User-Agent: data-research-bot/1.0" https://example.org',
    `curl -A "${UA}" https://shop.example.net/x`,
    `curl -A "${UA}" https://cdn.shop.example.net/x`,
    'curl -A "Mozilla/5.0" http://localhost:3000/ http://127.0.0.1:8080/ "http://[::1]:3000/"',
    'curl -A "Mozilla/5.0" localhost:3381/news',
    'PORT=3381; curl -A "Mozilla/5.0" http://localhost:$PORT/news',
    'npx playwright screenshot --user-agent "Mozilla/5.0" http://localhost:3000 a.png',
    'curl -A data-research-bot/1.0 https://example.org | grep -c "Mozilla/5.0"',
    'curl -A data-research-bot/1.0 https://example.org/Chrome/120.0/notes',
    `grep -rn "User-Agent: ${UA}" logs/`,
    'echo \'curl -A "Mozilla/5.0" https://example.org\'',
    'curl -A "Mozilla/5.0" localhost:3381/news; git commit -m "see https://example.org"',
    'git commit -m "guard: curl -A Mozilla/5.0 https://example.org is refused"',
    "git commit -m \"$(cat <<'EOF'\ncurl -A Mozilla/5.0 https://example.org\nEOF\n)\"",
    "cat > t.test.mjs <<'EOF'\nfetch('https://example.org',{headers:{'user-agent':'Mozilla/5.0'}})\nEOF",
    'gh pr create --body "example: curl -A Mozilla/5.0 https://example.org"',
    "node -e \"console.log(lines.filter(l => l.includes('Mozilla/5.0')).length)\"",
    'node --test tests/agent.test.mjs',
    '"/c/Program Files/Mozilla Firefox/firefox.exe" --version',
    'python - <<\'EOF\'\ns = open("a.ts").read().replace(\'const BROWSER_UA = "Mozilla/5.0";\', \'const UA = "curl/8.0";\')\nEOF',
  ]) assert.equal(run(c), null, c);
  const readScript = () => 'curl -A "Mozilla/5.0" https://example.org';
  for (const c of ['bash -n get.sh', 'node --check get.mjs']) assert.equal(run(c, 'Bash', { readScript }), null, c);
  assert.equal(run("$b = @'\ncurl -A Mozilla/5.0 https://example.org\n'@\nSet-Content note.md $b", 'PowerShell'), null);
});

test('a referer is not the address fetched, and many switches do not hang the hook', () => {
  for (const c of ['curl -A "Mozilla/5.0" -e http://localhost/ example.org/page', 'curl -A "Mozilla/5.0" --referer=https://shop.example.net/ example.org/page']) {
    assert.match(run(c) ?? '', refused, c);
  }
  const started = Date.now();
  run(`python ${'-X '.repeat(60)}x`);
  run(`node ${'--import '.repeat(60)}x`);
  assert.ok(Date.now() - started < 1000);
});

test('own hosts come from the config', () => {
  assert.deepEqual(normalizeConfig({ ownHosts: ['a.example'] }).ownHosts, ['a.example']);
  assert.deepEqual(normalizeConfig({ ownHosts: 'a.example' }).ownHosts, []);
  assert.match(check('Bash', { command: 'curl -A Mozilla/5.0 https://shop.example.net' }, { cwd: '/w', config: DEFAULT_CONFIG }) ?? '', refused);
});

test('a script file that sets a browser agent is found when it is run', () => {
  const files = {
    'get.py': "import requests\nrequests.get('https://example.org', headers={'User-Agent': 'Mozilla/5.0'})",
    'args.mjs': "const UA = 'Mozilla/5.0';\nawait fetch(process.argv[2], { headers: { 'user-agent': UA } });",
    'get.sh': 'curl -sA "Mozilla/5.0" https://example.org',
    'get.ps1': "iwr https://example.org -UserAgent 'Mozilla/5.0'",
    'own.mjs': "await fetch('http://localhost:3000', { headers: { 'user-agent': 'Mozilla/5.0' } });",
    'honest.mjs': "await fetch('https://example.org', { headers: { 'user-agent': 'data-research-bot/1.0' } });",
    'bots.mjs': "const isBrowser = (a) => a.includes('Mozilla/5.0');\nawait fetch('https://example.org');",
    'parse.py': "SAMPLE_UA = 'Mozilla/5.0'\nprint(SAMPLE_UA)",
  };
  const readScript = (path) => Object.entries(files).find(([name]) => path === resolve('/w', name) || path === resolve('/w/sub', name))?.[1] ?? '';
  for (const c of ['python get.py', 'node args.mjs https://example.org', 'bash get.sh', './get.sh', 'cd sub && python3 get.py', 'timeout 30 node "args.mjs"']) {
    assert.match(run(c, 'Bash', { readScript }) ?? '', refused, c);
  }
  assert.match(run('pwsh -File get.ps1', 'PowerShell', { readScript }) ?? '', refused);
  // No address in sight: a script in program code is refused, a shell script is left to the trace check.
  assert.match(run('node args.mjs', 'Bash', { readScript }) ?? '', refused);
  files['unseen.sh'] = 'curl -A "Mozilla/5.0" "$1"';
  assert.equal(run('bash unseen.sh', 'Bash', { readScript }), null);
  // An env-named file is never opened.
  const opened = [];
  run('bash .env.sh', 'Bash', { readScript: (path) => { opened.push(path); return ''; } });
  assert.deepEqual(opened, []);
  // A fault in this rule leaves the other rules working.
  const broken = () => { throw new Error('read failed'); };
  assert.match(run('node get.mjs; git reset --hard', 'Bash', { readScript: broken }) ?? '', /reset --hard/);
  files['mixed.sh'] = "SITE=\"${SITE:-https://shop.example.net}\"\nUA='Mozilla/5.0'\ncurl -sS https://api.example.org/purge\nGURL=$(site-tool url)\ncurl -A \"$UA\" \"$SITE/a\" \"$GURL\"";
  assert.equal(run('bash mixed.sh', 'Bash', { readScript }), null);
  assert.equal(run('python - <<\'EOF\'\nopen("get.py").read()\nEOF', 'Bash', { readScript }), null);
  assert.equal(run('curl -A "Mozilla/5.0" "$SITE/a"; SITE=https://shop.example.net; curl -A Mozilla/5.0 $SITE/b'), null);
  for (const c of ['node own.mjs', 'node honest.mjs', 'node bots.mjs', 'python parse.py', 'node missing.mjs', 'node --test get.py', 'python tests/get.py', 'cat get.py', 'git add get.py']) {
    assert.equal(run(c, 'Bash', { readScript }), null, c);
  }
});
