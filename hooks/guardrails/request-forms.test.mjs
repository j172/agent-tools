// Further ways of writing a fetch, for the video host rule. Run: node --test hooks/guardrails/request-forms.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { check, DEFAULT_CONFIG, fetchesVideoHost } from './guardrails.mjs';

const V = 'https://www.youtube.com/watch?v=abc';

const refused = [
  // inside backticks
  `x=\`curl -s ${V}\``,
  `echo \`curl -s ${V}\``,
  `echo "got \`wget -qO- ${V}\`"`,
  `cat <<EOF > n.md\n\`curl -s ${V}\`\nEOF`,
  // a shell's command text with escaped quotes
  `bash -c "node -e \\"fetch('${V}')\\""`,
  `cd /w && sh -c "python -c \\"import urllib.request as u; u.urlopen('${V}')\\""`,
  `timeout 20 bash -lc "curl -s \\"${V}\\""`,
  // input handed to a script
  `echo ${V} | node get.mjs`,
  `echo "${V}" | python -`,
  `printf '%s\\n' ${V} | bash get.sh`,
  `grep youtube.com list.txt | head -3 | ./get.sh`,
  `echo ${V} | python -c "import urllib.request,sys; urllib.request.urlopen(sys.stdin.read())"`,
  `cat <<'EOF' | node get.mjs\n${V}\nEOF`,
  `node get.mjs <<< "${V}"`,
];

const allowed = [
  `git commit -m 'note: \`curl ${V}\` is not the way'`,
  `echo "a \\\`curl ${V}\\\` in text"`,
  `# \`curl ${V}\`\nls`,
  `cat <<'EOF' > n.md\n\`curl -s ${V}\`\nEOF`,
  `git commit -m 'never bash -c "curl ${V}"'`,
  `echo bash -c "curl ${V}"`,
  `bash -c "echo \\"${V}\\""`,
  `echo ${V} | grep -c watch`,
  `echo ${V} | python -c "import sys; print(len(sys.stdin.read()))"`,
  `grep -o 'youtube.com' n.md | sort | uniq -c`,
  `echo ${V}; node get.mjs`,
  `echo ${V} || node get.mjs`,
];

test('these are fetches and are refused', () => {
  for (const command of refused) assert.equal(fetchesVideoHost(command), true, command);
});

test('text that only looks like them passes', () => {
  for (const command of allowed) assert.equal(fetchesVideoHost(command), false, command);
});

test('through the whole check', () => {
  assert.notEqual(check('Bash', { command: refused[0] }, { cwd: '/w', config: DEFAULT_CONFIG }), null);
  assert.equal(check('Bash', { command: allowed[0] }, { cwd: '/w', config: DEFAULT_CONFIG }), null);
});
