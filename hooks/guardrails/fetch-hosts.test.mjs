import { test } from 'node:test';
import assert from 'node:assert/strict';
import { check, DEFAULT_CONFIG } from './guardrails.mjs';

const blocked = (command, tool = 'Bash') => check(tool, { command }, { cwd: '/w', config: DEFAULT_CONFIG });

test('a fetching command that names a video host is refused', () => {
  for (const c of [
    'curl -sL https://www.youtube.com/watch?v=abc',
    'curl https://youtu.be/abc -o a.html',
    'wget "https://www.youtube-nocookie.com/embed/abc"',
    'cd x && curl.exe -A bot https://m.youtube.com/@name',
    'A=1 timeout 30 curl youtube.com',
    'rtk bypass curl https://youtube.com',
    'python -c "import urllib.request as u; u.urlopen(\'https://youtube.com\')"',
    'python fetch.py https://youtu.be/abc',
    'node -e "fetch(\'https://www.youtube.com/feeds/videos.xml\')"',
    "python - <<'EOF'\nimport requests\nrequests.get('https://youtube.com')\nEOF",
    'bash -c "curl https://youtu.be/abc"',
    'echo https://youtu.be/abc | xargs curl',
    'echo "$(curl -s https://youtube.com)"',
    'yt-dlp https://youtu.be/abc',
    'agent-browser open https://youtube.com/watch?v=abc',
    'npx -y firecrawl-cli@1 scrape https://youtu.be/abc',
    'npx firecrawl scrape https://youtu.be/abc',
    'npx playwright screenshot https://youtube.com a.png',
    'U=https://youtu.be/abc; curl -s "$U"',
  ]) assert.match(blocked(c) ?? '', /only through its official interface/, c);
  for (const c of [
    'Invoke-WebRequest -Uri https://www.youtube.com/watch?v=abc',
    '$r = iwr https://youtu.be/abc',
    'irm "https://youtube.com/oembed" | Out-String',
    '(Invoke-WebRequest https://youtube.com).Content',
    '(New-Object Net.WebClient).DownloadString("https://youtube.com")',
    "@'\nimport urllib.request\nurllib.request.urlopen('https://youtube.com')\n'@ | python -",
    'pwsh -Command "iwr https://youtube.com"',
    'curl `\n  https://youtube.com',
  ]) assert.match(blocked(c, 'PowerShell') ?? '', /official interface/, c);
});

test('the data interface, links in text, commits and tests, and other work pass', () => {
  for (const c of [
    'curl "https://www.googleapis.com/youtube/v3/videos?id=abc&part=snippet"',
    'curl https://youtube.googleapis.com/youtube/v3/channels',
    'curl https://notyoutube.com/ https://youtube.com.example.org/',
    'git commit -m "docs: see https://youtu.be/abc; curl youtube.com is refused"',
    'git commit -m "$(cat <<\'EOF\'\nnote\ncurl https://youtube.com\nEOF\n)"',
    "cat > t.test.mjs <<'EOF'\nfetch('https://youtube.com')\nEOF",
    'echo "watch https://youtube.com/abc"',
    'grep -rn "youtube.com" app',
    'node --test tests/player.test.mjs',
    'npx eslint app/youtube.ts',
    'npm exec tsc -- --noEmit',
    'curl https://example.com && echo youtube.com',
    'gh pr create --body "embeds youtube-nocookie.com"',
  ]) assert.equal(blocked(c), null, c);
  assert.equal(blocked("$body = @'\nhttps://youtube.com\n'@\nSet-Content note.md $body", 'PowerShell'), null);
});
