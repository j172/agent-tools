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
  // a script's own flags, other receivers, other shells' spellings
  `echo ${V} | node get.mjs -e prod`,
  `echo ${V} | python get.py -c 3`,
  `echo ${V} | bash -c 'read u; curl "$u"'`,
  `echo ${V} |& node get.mjs`,
  `echo ${V} | (node get.mjs)`,
  `echo ${V} | { node get.mjs; }`,
  `echo ${V} | while read u; do curl "$u"; done`,
  `echo ${V} | ./get.mjs`,
  `echo ${V} | npx tsx get.ts`,
  `echo ${V} | npm run get`,
  `bash get.sh <<'EOF'\n${V}\nEOF`,
  `./get.sh <<EOF\n${V}\nEOF`,
  `node get.mjs <<EOF\n${V}\nEOF`,
  `bash -euo pipefail -c "node -e \\"fetch('${V}')\\""`,
  `bash --login -c "node -e \\"fetch('${V}')\\""`,
  `/bin/bash -c "node -e \\"fetch('${V}')\\""`,
  `echo $'a\\'b' ${V} | node get.mjs`,
  `echo ${V} \${v/ #/} | node get.mjs`,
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
  `echo ${V} | while read u; do echo "$u"; done`,
  `echo ${V} | (grep -c watch)`,
  `echo ${V} | npm ls`,
  `echo $'a\\'b' ${V} | grep -c watch`,
  `bash get.sh abc; cat <<EOF > n.md\n${V}\nEOF`,
  `/bin/bash -c "echo \\"${V}\\""`,
];

test('these are fetches and are refused', () => {
  for (const command of refused) assert.equal(fetchesVideoHost(command), true, command);
});

test('text that only looks like them passes', () => {
  for (const command of allowed) assert.equal(fetchesVideoHost(command), false, command);
});

test('a long row of options is read quickly', () => {
  const started = Date.now();
  assert.equal(fetchesVideoHost(`bash ${'--x '.repeat(26)}get.sh ${V}`), false);
  assert.ok(Date.now() - started < 1000, `took ${Date.now() - started} ms`);
});

test('through the whole check', () => {
  assert.notEqual(check('Bash', { command: refused[0] }, { cwd: '/w', config: DEFAULT_CONFIG }), null);
  assert.equal(check('Bash', { command: allowed[0] }, { cwd: '/w', config: DEFAULT_CONFIG }), null);
});
