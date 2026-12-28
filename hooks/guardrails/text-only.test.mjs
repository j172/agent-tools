// A command whose programs cannot send a request only handles text, and passes. Run: node --test hooks/guardrails/text-only.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { check, DEFAULT_CONFIG } from './guardrails.mjs';

const UA = 'Mozilla/5.0';
const V = 'https://www.youtube.com/watch?v=abc';
const files = {
  'gate.mjs': "import { readFileSync } from 'node:fs';\nimport path from 'node:path';\n// Use: node gate.mjs <host> && <fetch>\nconsole.log(readFileSync(path.join('.', 'hosts.md'), 'utf8').includes(process.argv[2]));\n",
  'get.mjs': 'const r = await fetch(process.argv[2]);\n',
  'run.mjs': "import { execFileSync } from 'node:child_process';\nexecFileSync(process.argv[2]);\n",
  'lib.mjs': "import { go } from './other.mjs';\ngo(process.argv[2]);\n",
  'note.py': "import sys\nopen('n.md', 'a').write(sys.argv[1])\n",
};
const read = (path) => files[path.replace(/\\/g, '/').split('/').pop()] ?? '';
const refused = (command, tool = 'Bash') => check(tool, { command }, { cwd: '/w', config: DEFAULT_CONFIG, readScript: read }) !== null;

const passes = [
  `node gate.mjs www.youtube.com --lane A`,
  `export MSYS_NO_PATHCONV=1; mkdir -p out; node gate.mjs www.youtube.com`,
  `cd /w && node gate.mjs www.youtube.com; node gate.mjs example.org | tail -1`,
  `r=$(node gate.mjs www.youtube.com); c=$?; echo "$r" | tail -1`,
  `for h in example.org www.youtube.com; do node gate.mjs $h; done`,
  `python note.py "${V}"`,
  `node -e "const fs=require('fs');fs.writeFileSync('a.md','${V}')"`,
  `node -e 'const d=require("path");for(const h of ["youtube.com"])console.log(h)'`,
  `python -I - <<'EOF'\nimport io\nt=io.open('a.md',encoding='utf-8').read()\nopen('a.md','w').write(t+'${V}')\nEOF`,
  `python - <<'EOF'\nopen('n.md','w').write('curl -A "${UA}" https://example.org')\nEOF`,
  `cd /w; grep -n 'youtube' notes.md | head -3; python -c "print('youtu.be')"`,
];

const stays = [
  `curl -s "https://www.youtube.com/oembed?url=${V}"`,
  `node get.mjs "${V}"`,
  `node run.mjs www.youtube.com`,
  `node lib.mjs www.youtube.com`,
  `node missing.mjs www.youtube.com`,
  `node $H www.youtube.com`,
  `node gate.mjs www.youtube.com && curl -sL "$U"`,
  `node gate.mjs www.youtube.com; bash get.sh abc`,
  `node gate.mjs www.youtube.com; ./get.sh abc`,
  `node gate.mjs www.youtube.com; npm run fetch`,
  `bash -c "curl -s ${V}"`,
  `node -e "fetch('${V}')"`,
  `node -e "const f=fetch; f('${V}')"`,
  `node -e "require('https').get('${V}')"`,
  `node -e "const r=require; r('https').get('${V}')"`,
  `node -e "import('node:https').then((h)=>h.get('${V}'))"`,
  `node -e "globalThis['fe'+'tch']('${V}')"`,
  `node -e "process.binding('x'); 'youtube.com'"`,
  `node --require ./x.js -e "'youtube.com'"`,
  `NODE_OPTIONS=--require=./x.js node -e "'youtube.com'"`,
  `python -c "import urllib.request as u; u.urlopen('${V}')"`,
  `python -c "import sys; sys.modules['os'].system('x ${V}')"`,
  `python -c "__import__('os').system('x ${V}')"`,
  `python -c "exec(open('x').read()); 'youtube.com'"`,
  `python -m http.client www.youtube.com`,
  `python - youtube.com < prog.py`,
  `cat > gate.mjs <<'EOF'\nawait fetch('${V}')\nEOF\nnode gate.mjs www.youtube.com`,
  `git checkout other && node gate.mjs www.youtube.com`,
  `export NODE_OPTIONS=--require=./x.js; node gate.mjs www.youtube.com`,
  `sed -i s/a/b/ gate.mjs && node gate.mjs www.youtube.com`,
  `python - <<EOF\nprint("$(curl -s ${V})")\nEOF`,
];

test('text that sends no request passes', () => {
  for (const c of passes) assert.equal(refused(c), false, c);
});

test('a request, or one that cannot be ruled out, is still refused', () => {
  for (const c of stays) assert.equal(refused(c), true, c);
});

test('the PowerShell tool is not relaxed', () => {
  assert.equal(refused('node gate.mjs www.youtube.com', 'PowerShell'), true);
});
