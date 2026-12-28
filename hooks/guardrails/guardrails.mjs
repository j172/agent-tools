#!/usr/bin/env node
// Claude Code guardrail hook, shared across projects. Per-project policy lives in
// <project>/.agents/guardrails.config.json (see config.example.json); this file holds no project names.
// Always blocks (every project): git reset --hard, git clean (except a dry run), force push, git branch -D,
//   git worktree remove --force, git checkout/restore/switch that discards the working tree, reading or naming .env files,
//   a fetching command that names a video page host, or that carries a browser's user agent to a host that is not ours.
// Blocks by config: pushing protected branches (except from allowed worktree folder names), merging PRs (same),
//   editing forbidden paths, editing an existing tracked test file the ticket did not list, ports per worktree-name pattern.
// Stop hook (config stopGate): red `npm run typecheck` or red changed tests block finishing, at most STOP_BUDGET times in a row.
// Fails closed: unreadable stdin or an error inside a check refuses the call; with a missing or broken config the strictest
// project rules apply. A hook that cannot start (no `node`, a damaged file) or is cut off by its timeout cannot refuse anything.
// It only ever ADDS blocks. Exit 2 + stderr = block; exit 0 = allow. No network, no secrets read.
// Input: Claude Code hook JSON on stdin ({ tool_name, tool_input, cwd, hook_event_name }).
import { basename, dirname, join, resolve } from 'node:path';
import { existsSync, lstatSync, readFileSync, writeFileSync, rmSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';

export const CONFIG_PATH = '.agents/guardrails.config.json';

/** Policy used when a project has no config file: only the global rules apply. */
export const DEFAULT_CONFIG = Object.freeze({
  project: 'unconfigured',
  checkoutRoots: [],
  protectedBranches: ['main', 'master'],
  pushProtectedAllowedDirs: [],
  mergeAllowedDirs: [],
  escalateTo: 'the maintainer',
  forbiddenPaths: [],
  forbiddenPathsExemptDirs: [],
  testEditDeny: false,
  testEditAllowEnv: 'CLAUDE_ALLOW_TEST_EDITS',
  portRules: [],
  blockWikiRawUrl: false,
  stopGate: false,
  ownHosts: [],
});

/** Merge a parsed config over the defaults; unknown keys are ignored, wrong types fall back to the default. */
export function normalizeConfig(raw) {
  const out = { ...DEFAULT_CONFIG };
  if (!raw || typeof raw !== 'object') return out;
  const arr = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string');
  for (const k of ['checkoutRoots', 'protectedBranches', 'pushProtectedAllowedDirs', 'mergeAllowedDirs', 'forbiddenPaths', 'forbiddenPathsExemptDirs', 'ownHosts']) {
    if (arr(raw[k])) out[k] = raw[k];
  }
  for (const k of ['project', 'escalateTo', 'testEditAllowEnv']) if (typeof raw[k] === 'string' && raw[k]) out[k] = raw[k];
  for (const k of ['testEditDeny', 'blockWikiRawUrl', 'stopGate']) if (typeof raw[k] === 'boolean') out[k] = raw[k];
  if (Array.isArray(raw.portRules)) {
    out.portRules = raw.portRules.filter((r) => r && typeof r.dirPattern === 'string' && Array.isArray(r.blockedPorts) && r.blockedPorts.every((p) => Number.isInteger(p)) && typeof r.message === 'string');
  }
  return out;
}

/** Read the project's config; a missing or unparseable file gives the defaults (fail open on the project rules). */
export function loadConfig(projectDir, deps = {}) {
  const read = deps.read ?? ((p) => readFileSync(p, 'utf8'));
  try { return normalizeConfig(JSON.parse(read(join(String(projectDir ?? ''), CONFIG_PATH)))); } catch { return { ...DEFAULT_CONFIG }; }
}

const norm = (p) => String(p ?? '').replace(/\\/g, '/').replace(/\/+$/, '');

/** True when the path is inside one of the config's checkout roots (case-insensitive). No roots configured means no project rules. */
export function inProject(p, cfg) {
  const s = norm(p).toLowerCase();
  return cfg.checkoutRoots.some((root) => { const r = norm(root).toLowerCase(); return s === r || s.startsWith(r + '/'); });
}

const ENV_FILE = String.raw`(?:^|[\s/\\"'=])\.env(?:\.(?!example\b|sample\b|template\b|dist\b)[\w.-]+)?(?=$|[\s"'|;&)])`;
const ENV_ARG_VERB = String.raw`--env-file\b|\b(?:copy-item|copy|cp|mv|move|move-item|import-clixml)\b|\bReadAll(?:Text|Lines|Bytes)\b|\bReadLines\b|\bOpenRead\b|\bOpenText\b`;
const READ_VERB = String.raw`\b(?:cat|type|more|less|head|tail|grep|egrep|rg|ripgrep|sed|awk|cut|sort|strings|od|xxd|bat|nl|tac|source|gc|get-content|select-string|sls|findstr|import-csv)\b|(?:^|[;&|(]\s*)\.\s+\S*\.env|\bnode\s+-e\b.*\.env`;

// PowerShell spells the same reads differently: any capitals, -Path:x, comma lists, blocks, and its own copy and rename
// aliases. ops.env is the one other env file name the permission rules already refuse to the other shell.
const PS_ENV_FILE = String.raw`(?:(?:^|[\s/\\"'=:,(])\.env(?:\.(?!example\b|sample\b|template\b|dist\b)[\w.-]+)?|(?:^|[\s/\\"'=:,(])ops\.env)(?=$|[\s"'|;&),}])`;
const PS_READ_VERB = String.raw`\b(?:format-hex|fhx)\b|\bswitch\b[^;&|]*\s-file\b|\s-infile\b|\bStreamReader\b`;
const PS_ARG_VERB = String.raw`\b(?:cpi|mi|ren|rni|rename-item)\b`;

/** True when a PowerShell command reads, copies or renames an env file in one of its own spellings. Text bodies are not commands. */
export function powershellEnvRead(command) {
  const code = statements(command).join(' ; ').replace(/\s+/g, ' ');
  if (!new RegExp(PS_ENV_FILE, 'i').test(` ${code}`)) return false;
  return [READ_VERB, PS_READ_VERB, ENV_ARG_VERB, PS_ARG_VERB].some((verbs) => new RegExp(verbs, 'i').test(code));
}

/** True when the text holds a *.wikipedia.org URL on index.php with action=raw or action=render. */
export function wikiRawUrl(text) {
  const s = String(text ?? '').replace(/%([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
  return /wikipedia\.org[^\s'"`]*index\.php[^\s'"`]*[?&]action\s*=\s*(?:raw|render)\b/i.test(s);
}

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const TEST_FILE = /(?:^|\/)tests\/[^/]+\.test\.(?:ts|mts|cts|js|mjs|cjs)$/;
function gitTracked(file, cwd) {
  const r = spawnSync('git', ['ls-files', '--error-unmatch', '--', file], { cwd, stdio: 'ignore', timeout: 5000 });
  if (r.error || r.status === null) throw new Error('git did not answer');
  return r.status === 0;
}

/** Repo-relative, slash-normalized form of an absolute edit path under the project dir ('' when outside it). */
function relativeTo(file, projectDir) {
  const f = norm(file);
  const d = norm(projectDir);
  return d && f.toLowerCase().startsWith(d.toLowerCase() + '/') ? f.slice(d.length + 1) : '';
}

/** Reason when the edit touches a forbidden path (exact path, or a directory prefix ending in '/'), otherwise null. */
export function forbiddenPathBlock(toolName, toolInput = {}, ctx = {}) {
  const cfg = ctx.config ?? DEFAULT_CONFIG;
  if (!EDIT_TOOLS.has(String(toolName ?? '')) || !cfg.forbiddenPaths.length) return null;
  const fullDir = String(ctx.projectDir ?? ctx.cwd ?? '');
  if (!inProject(fullDir, cfg) || cfg.forbiddenPathsExemptDirs.includes(basename(norm(fullDir)))) return null;
  const rel = relativeTo(String(toolInput.file_path ?? toolInput.notebook_path ?? ''), fullDir).toLowerCase();
  if (!rel) return null;
  const hit = cfg.forbiddenPaths.find((p) => { const q = p.replace(/\\/g, '/').toLowerCase(); return q.endsWith('/') ? rel.startsWith(q) : rel === q; });
  return hit ? `editing ${hit} is not allowed from this worktree. Ask ${cfg.escalateTo} to make or approve the change.` : null;
}

/** Reason when the edit targets an existing tracked test file the ticket did not list, otherwise null. */
export function testEditBlock(toolName, toolInput = {}, ctx = {}) {
  const cfg = ctx.config ?? DEFAULT_CONFIG;
  if (!cfg.testEditDeny || !EDIT_TOOLS.has(String(toolName ?? ''))) return null;
  const file = norm(toolInput.file_path ?? toolInput.notebook_path ?? '');
  if (!TEST_FILE.test(file)) return null;
  const fullDir = String(ctx.projectDir ?? ctx.cwd ?? '');
  if (!inProject(fullDir, cfg)) return null;
  const allow = String(ctx.allowTestEdits ?? process.env[cfg.testEditAllowEnv] ?? '').split(',').map((x) => norm(x.trim())).filter(Boolean);
  const low = file.toLowerCase();
  if (allow.some((a) => low === a.toLowerCase() || low.endsWith('/' + a.toLowerCase()))) return null;
  if (!(ctx.isTracked ?? gitTracked)(file, fullDir)) return null; // a new test file is always fine
  return `editing an existing test file is not allowed unless the ticket lists it as changeable. Add a NEW test file, or ask ${cfg.escalateTo} to list this file in the ticket (${cfg.testEditAllowEnv}).`;
}

// Linked installs: a worktree's node_modules is a link to the shared packages of the main checkout.
// An install, prune or recursive delete there empties the packages of EVERY worktree.
const isLink = (p) => { try { return lstatSync(p).isSymbolicLink(); } catch { return false; } };
const exists = (p) => { try { lstatSync(p); return true; } catch { return false; } };
const shellPath = (p) => String(p).replace(/^["']|["']$/g, '').replace(/\\/g, '/').replace(/^\/([a-zA-Z])(?=\/|$)/, '$1:/').replace(/(?<=.)\/+$/, '');
/** The linked node_modules an install in `dir` would write to: npm uses the nearest folder upwards with a package.json or node_modules. */
function linkedModules(dir) {
  for (let d = resolve(dir); ; d = dirname(d)) {
    if (isLink(`${d}/node_modules`)) return `${d}/node_modules`;
    if (exists(`${d}/package.json`) || exists(`${d}/node_modules`) || dirname(d) === d) return null;
  }
}
const NPM_WRITES = /^(?:ci|clean-install|ic|install-clean|install|i|in|add|install-test|it|install-ci-test|cit|update|up|upgrade|uninstall|remove|rm|r|un|unlink|link|ln|prune|dedupe|ddp|rebuild|rb)$/;

// Splits a command line into the commands it runs. Quoted text stays one word, so a mere mention is no command. $( ) and
// backticks run even inside double quotes; here-document and here-string bodies are data unless a shell reads them.
function parseShell(src, ps) {
  const esc = ps ? '`' : '\\';
  const segments = [];
  let seg = { words: [], subs: [], bodies: [] }, word = null, pending = [], ok = true, simple = true;
  const add = (t) => { word = (word ?? '') + t; };
  const endWord = () => { if (word !== null) seg.words.push(word); word = null; };
  const endSeg = () => { endWord(); if (seg.words.length || seg.subs.length || seg.bodies.length) segments.push(seg); seg = { words: [], subs: [], bodies: [] }; };
  /** Index of the ")" closing the "(" just before `from`, or the end of the text. */
  const close = (from) => {
    let depth = 1, q = null;
    for (let k = from; k < src.length; k += 1) {
      const ch = src[k];
      if (q) { if (ch === esc && q === '"') k += 1; else if (ch === q) q = null; }
      else if (ch === '"' || ch === "'") q = ch;
      else if (ch === '(') depth += 1;
      else if (ch === ')' && (depth -= 1) === 0) return k;
    }
    return src.length;
  };
  const substitutions = (text) => {
    const out = [...text.matchAll(/\$\(([^]*)\)/g)].map((m) => m[1]);
    if (!ps) out.push(...[...text.matchAll(/`([^`]*)`/g)].map((m) => m[1]));
    return out;
  };
  for (let i = 0; i < src.length; i += 1) {
    const c = src[i], next = src[i + 1] ?? '';
    if (c === esc) {
      if (next === '\n' || (next === '\r' && src[i + 2] === '\n')) { i += next === '\r' ? 2 : 1; continue; }
      if (ps || /["'`\\;&|()<>$ \t#]/.test(next)) { add(next); i += 1; } else add(c); // else a Windows path
    } else if (ps && c === '@' && /^@["']\r?\n/.test(src.slice(i, i + 4))) {
      const end = src.indexOf(`\n${next}@`, i + 2);
      if (end < 0) { ok = false; break; }
      const body = src.slice(src.indexOf('\n', i) + 1, end);
      seg.bodies.push(body);
      if (next === '"') seg.subs.push(...substitutions(body));
      add('');
      i = end + 2;
    } else if (c === "'") {
      const end = src.indexOf("'", i + 1);
      if (end < 0) { ok = false; break; }
      add(src.slice(i + 1, end));
      i = end;
      if (ps && src[i + 1] === "'") add("'"); // '' is one quote; the next turn reopens the string
    } else if (c === '"') {
      let k = i + 1, text = '';
      for (; k < src.length; k += 1) {
        const ch = src[k];
        if (ch === esc && (ps || /["\\$`\n]/.test(src[k + 1] ?? ''))) { text += src[k + 1] ?? ''; k += 1; }
        else if (ch === '$' && src[k + 1] === '(') { const e = close(k + 2); seg.subs.push(src.slice(k + 2, e)); text += src.slice(k, e + 1); k = e; }
        else if (!ps && ch === '`') {
          const e = src.indexOf('`', k + 1);
          if (e < 0) { k = src.length; break; }
          seg.subs.push(src.slice(k + 1, e)); text += src.slice(k, e + 1); k = e;
        } else if (ch === '"') { if (ps && src[k + 1] === '"') { text += '"'; k += 1; } else break; }
        else text += ch;
      }
      if (k >= src.length) { ok = false; break; }
      add(text);
      i = k;
    } else if (c === '#' && word === null) {
      while (i + 1 < src.length && src[i + 1] !== '\n') i += 1;
    } else if (!ps && c === '<' && next === '<' && src[i + 2] !== '<' && src[i - 1] !== '<') {
      const m = src.slice(i).match(/^<<(-?)[ \t]*(\\?)(["']?)([A-Za-z_][\w.-]*)\3/);
      if (!m) { add('<<'); i += 1; continue; }
      endWord();
      simple = false;
      pending.push({ delim: m[4], quoted: Boolean(m[2] || m[3]), dash: Boolean(m[1]), seg });
      i += m[0].length - 1;
    } else if (c === '\n') {
      endSeg();
      for (const h of pending) {
        const lines = src.slice(i + 1).split('\n');
        const at = lines.findIndex((l) => (h.dash ? l.replace(/^\t+/, '') : l).replace(/\r$/, '') === h.delim);
        const body = lines.slice(0, at < 0 ? lines.length : at).join('\n');
        h.seg.bodies.push(body);
        if (at < 0) h.seg.subs.push(body); // never closed: read it as commands
        else if (!h.quoted) h.seg.subs.push(...substitutions(body));
        i += at < 0 ? src.length : lines.slice(0, at + 1).join('\n').length + 1;
        if (!segments.includes(h.seg)) segments.push(h.seg);
      }
      pending = [];
    } else if (c === ' ' || c === '\t' || c === '\r') endWord();
    else if ('|<>()'.includes(c) || (!ps && c === '`')) { simple = false; if ('|()`'.includes(c) && !(c === '|' && src[i - 1] === '>')) endSeg(); else add(c); }
    else if ((c === '&' && (next === '>' || /[<>]/.test(src[i - 1] ?? ''))) || (c === '|' && src[i - 1] === '>')) add(c); // part of a redirect
    else if (';&|()'.includes(c) || (!ps && c === '`')) endSeg();
    else add(c);
  }
  endSeg();
  return { segments, ok, simple };
}

/** Drops what stands in front of the real command. */
function unwrap(words) {
  let w = words;
  for (;;) {
    if (/^[A-Za-z_]\w*=/.test(w[0] ?? '')) w = w.slice(1);
    else if (/^(?:rtk|bypass|time|command|exec|env|npx|call|sudo|nohup|then|do|else|elif|if|while|until|!|\{)$/i.test(w[0] ?? '')) w = w.slice(1);
    else if (/^timeout$/i.test(w[0] ?? '')) w = w.slice(2);
    else return w;
  }
}
const toolOf = (w) => basename(shellPath(w[0] ?? '')).toLowerCase().replace(/\.(?:cmd|exe|ps1)$/, '');
const joined = (args) => (args.length === 1 ? args[0] : args.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' '));

/** What a shell or eval command runs: { script, ps } for a script in its arguments, { stdin: true } when it reads one, else null. */
function innerShell(tool, args, ps) {
  if (/^(?:bash|sh|zsh|dash|ksh)$/.test(tool)) {
    const k = args.findIndex((a) => /^-[a-z]*c$/.test(a));
    if (k >= 0) return { script: args[k + 1] ?? '', ps: false };
    // -s reads the script from standard input, whatever arguments follow
    return args.some((a) => /^-[a-z]*s[a-z]*$/.test(a)) || args.every((a, i) => args[i - 1] === '<<<' || /^-|^<|^\/dev\/stdin$/.test(a)) ? { stdin: true } : null;
  }
  if (tool === 'cmd') {
    const k = args.findIndex((a) => /^\/{1,2}[ck]$/i.test(a));
    return k >= 0 ? { script: joined(args.slice(k + 1)), ps: true } : { stdin: true }; // cmd keeps "\" literal, like PowerShell
  }
  if (tool === 'powershell' || tool === 'pwsh') {
    for (let k = 0; k < args.length; k += 1) {
      const a = args[k];
      if (/^[-/]e(?:c|nc?|ncodedcommand)?$/i.test(a)) return { script: Buffer.from(args[k + 1] ?? '', 'base64').toString('utf16le'), ps: true };
      if (/^[-/]c(?:o(?:m(?:m(?:a(?:nd?)?)?)?)?)?$/i.test(a)) return args[k + 1] === '-' ? { stdin: true } : { script: joined(args.slice(k + 1)), ps: true };
      if (/^[-/]f(?:ile)?$/i.test(a)) return null;
      if (/^[-/](?:ex|ep|executionpolicy|w|windowstyle|v|version|inputformat|outputformat|wd|workingdirectory)$/i.test(a)) k += 1;
      else if (!/^[-/<]/.test(a)) return { script: joined(args.slice(k)), ps: true };
    }
    return { stdin: true };
  }
  if (tool === 'eval' || tool === 'iex' || tool === 'invoke-expression') return { script: args.join(' '), ps };
  if (tool === 'source' || tool === '.') return args[0] === '/dev/stdin' ? { stdin: true } : null;
  return null;
}

// The earlier check, word for word, in its own scope. A command is refused when it or the newer check refuses.
export const earlierCheck = (() => {
const isLink = (p) => { try { return lstatSync(p).isSymbolicLink(); } catch { return false; } };
const exists = (p) => { try { lstatSync(p); return true; } catch { return false; } };
const winPath = (p) => String(p).replace(/^["']|["']$/g, '').replace(/\\/g, '/').replace(/^\/([a-zA-Z])(?=\/|$)/, '$1:/').replace(/(?<=.)\/+$/, '');
/** The linked node_modules an install in `dir` would write to: npm uses the nearest folder upwards with a package.json or node_modules. */
function linkedModules(dir) {
  for (let d = resolve(dir); ; d = dirname(d)) {
    if (isLink(`${d}/node_modules`)) return `${d}/node_modules`;
    if (exists(`${d}/package.json`) || exists(`${d}/node_modules`) || dirname(d) === d) return null;
  }
}
const NPM_WRITES = /^(?:ci|clean-install|ic|install-clean|install|i|in|add|install-test|it|install-ci-test|cit|update|up|upgrade|uninstall|remove|rm|r|un|unlink|link|ln|prune|dedupe|ddp|rebuild|rb)$/;
const WORDS = /"[^"]*"|'[^']*'|[^\s"']+/g;

/** @returns {string | null} the linked node_modules that this command would change, otherwise null */
function linkedInstall(command, cwd) {
  let dir = winPath(cwd || '.');
  for (const raw of String(command ?? '').split(/&&|\|\||[;\n|()]/)) {
    let w = (raw.trim().match(WORDS) ?? []).map((x) => x.replace(/^["']|["']$/g, ''));
    for (;;) { // wrappers in front of the real command
      if (/^[A-Za-z_]\w*=/.test(w[0] ?? '')) w = w.slice(1);
      else if (/^(?:rtk|bypass|time|command|exec|env|npx|call)$/i.test(w[0] ?? '')) w = w.slice(1);
      else if (/^timeout$/i.test(w[0] ?? '')) w = w.slice(2);
      else if (/^cmd(?:\.exe)?$/i.test(w[0] ?? '') && /^\/{1,2}c$/i.test(w[1] ?? '')) w = w.slice(2);
      else break;
    }
    const tool = basename(winPath(w[0] ?? '')).toLowerCase().replace(/\.(?:cmd|exe|ps1)$/, '');
    const args = w.slice(1);
    const plain = args.filter((a) => !/^-|^\/[a-z]$|^\d*[<>]/i.test(a));
    if (/^(?:cd|chdir|pushd|set-location|push-location|sl)$/.test(tool)) { if (plain[0]) dir = resolve(dir, winPath(plain[0])); continue; }
    if (/^(?:npm|pnpm|yarn|bun)$/.test(tool)) {
      let at = dir, verb = null;
      for (let i = 0; i < args.length; i += 1) {
        const m = args[i].match(/^(?:--prefix|--dir|--cwd|-C)(?:=(.*))?$/);
        if (m) at = resolve(dir, winPath(m[1] ?? args[(i += 1)] ?? '.'));
        else if (verb === null && !args[i].startsWith('-') && !/^\d*[<>]/.test(args[i])) verb = args[i].toLowerCase();
      }
      if (args.some((a) => /^(?:-g|--global|--dry-run|--package-lock-only|--version|-v|--help|-h)$/.test(a))) continue;
      const writes = verb === null ? tool === 'yarn' : NPM_WRITES.test(verb) || (verb === 'audit' && args.includes('fix'));
      const hit = writes && linkedModules(at);
      if (hit) return hit;
      continue;
    }
    // A recursive delete that goes into the link, or takes a folder that holds one. Removing the link alone (rmdir without /s, rm without -r) is right.
    const recursive = tool === 'rimraf' || (tool === 'rm' && args.some((a) => /^-[a-z]*r|^--recursive$|^-recurse$/i.test(a))) || (/^(?:remove-item|ri|del|erase|rd|rmdir)$/.test(tool) && args.some((a) => /^-r(?:ecurse)?$|^\/s$/i.test(a)));
    if (!recursive) continue;
    for (const a of plain) {
      const p = resolve(dir, winPath(a));
      if (isLink(`${p}/node_modules`)) return `${p}/node_modules`;
      const m = p.replace(/\\/g, '/').match(/^(.*?\/node_modules)(?:\/|$)/);
      if (m && isLink(m[1])) return m[1];
    }
  }
  return null;
}
return linkedInstall;
})();

// Errors seen while one call is checked. A rule that fails lets the others run, and the call is refused all the same.
let faults = 0;
const attempt = (check, otherwise) => { try { return check(); } catch { faults += 1; return otherwise; } };

/** The answer of the first check, else of the second. A fault in one never switches off the other. */
export function either(first, second) {
  const run = (check) => attempt(check, null);
  return run(first) ?? run(second);
}

/** @returns {string | null} the linked node_modules that this command would change, otherwise null */
export function linkedInstall(command, cwd, shell = 'Bash') {
  // The earlier check goes first, on the command as it came.
  return either(() => earlierCheck(command, cwd), () => newerCheck(command, cwd, shell));
}

function newerCheck(command, cwd, shell) {
  const src = String(command ?? ''), ps = shell === 'PowerShell', dir = shellPath(cwd || '.');
  // The plain split decides by default. The parser adds what it finds, and alone decides only for plain text.
  return scan(src, ps, { dir }, 0) ?? (plainText(src, ps) ? null : plainSplit(src, { dir }) ?? quotedText(src, dir, 0));
}

/** True when the line only carries text: search patterns, echo and commit messages, with no pipe, substitution or redirect. */
function plainText(src, ps) {
  // PowerShell is never exempted, nor is a line with $' or a character outside plain printable text.
  if (ps || /\$'|[^\t\n\x20-\x7E]/.test(src)) return false;
  let parsed;
  try { parsed = parseShell(src, ps); } catch { faults += 1; return false; }
  return parsed.ok && parsed.simple && parsed.segments.every(({ words: w, subs }) => {
    if (subs.length) return false;
    if (/^(?:echo|write-output|grep|egrep|fgrep)$/i.test(w[0] ?? '')) return true;
    if (w[0] === 'rg') return !w.some((a) => a.startsWith('--pre'));
    if (w[0] === 'git') return (w[1] === '-C' ? w[3] : w[1]) === 'commit';
    // PowerShell: one text put in a variable, for a commit message
    return ps && /^\$\w+$/.test(w[0] ?? '') && w[1] === '=' && w.length === 3;
  });
}

/** Each quoted text of a line that is not plain is read as a command line too, leading options dropped. */
function quotedText(src, dir, depth) {
  if (depth > 3) return null;
  for (const m of src.matchAll(/"((?:\\[^]|[^"\\])*)"|'([^']*)'/g)) {
    const text = (m[1] ?? m[2]).replace(/\\(["'])/g, '$1').replace(/^\s*(?:[-/]\S+\s+)+/, '');
    const hit = plainSplit(text, { dir }) ?? quotedText(text, dir, depth + 1);
    if (hit) return hit;
  }
  return null;
}

/** Every separator ends a command, quoted or not. */
function plainSplit(src, at) {
  for (const piece of src.split(/&&|\|\||[;\n|()]/)) {
    let w = unwrap((piece.trim().match(/"[^"]*"|'[^']*'|[^\s"']+/g) ?? []).map((x) => x.replace(/^["']|["']$/g, '')));
    while (/^cmd(?:\.exe)?$/i.test(w[0] ?? '') && /^\/{1,2}c$/i.test(w[1] ?? '')) w = unwrap(w.slice(2));
    const hit = runs(toolOf(w), w.slice(1), at);
    if (hit) return hit;
  }
  return null;
}

function scan(src, ps, at, depth) {
  if (depth > 5) return null;
  let segments, ok = false;
  // A parser crash must not switch this rule (or the ones after it) off.
  try { ({ segments, ok } = parseShell(src, ps)); } catch { faults += 1; ok = false; }
  // Unbalanced quotes: read every piece as a command, which refuses more rather than less.
  if (!ok) segments = src.split(/&&|\|\||[;&\n|()]/).map((p) => ({ words: (p.match(/[^\s"']+/g) ?? []), subs: [], bodies: [] }));
  const readsStdin = segments.some((g) => { const w = unwrap(g.words); return innerShell(toolOf(w), w.slice(1), ps)?.stdin; });
  for (const g of segments) {
    for (const sub of g.subs) { const hit = scan(sub, ps, { ...at }, depth + 1); if (hit) return hit; }
    const w = unwrap(g.words);
    const tool = toolOf(w);
    const args = w.slice(1);
    const inner = innerShell(tool, args, ps);
    if (inner?.script) { const hit = scan(inner.script, inner.ps, { ...at }, depth + 1); if (hit) return hit; }
    if (readsStdin) {
      const fed = [...g.bodies, ...args.filter((a, k) => args[k - 1] === '<<<'), ...args.filter((a) => a.startsWith('<<<') && a.length > 3).map((a) => a.slice(3))];
      for (const body of fed) { const hit = scan(body, ps, { ...at }, depth + 1); if (hit) return hit; }
    }
    const hit = runs(tool, args, at);
    if (hit) return hit;
  }
  return null;
}

/** One command: follows cd in `at`, and returns the linked node_modules it would change. */
function runs(tool, args, at) {
  const { dir } = at;
  const plain = args.filter((a) => !/^-|^\/[a-z]$|^\d*[<>]/i.test(a));
  if (/^(?:cd|chdir|pushd|set-location|push-location|sl)$/.test(tool)) { if (plain[0]) at.dir = resolve(dir, shellPath(plain[0])); return null; }
  if (/^(?:npm|pnpm|yarn|bun)$/.test(tool)) {
    let where = dir, verb = null;
    for (let i = 0; i < args.length; i += 1) {
      const m = args[i].match(/^(?:--prefix|--dir|--cwd|-C)(?:=(.*))?$/);
      if (m) where = resolve(dir, shellPath(m[1] ?? args[(i += 1)] ?? '.'));
      else if (verb === null && !args[i].startsWith('-') && !/^\d*[<>]/.test(args[i])) verb = args[i].toLowerCase();
    }
    if (args.some((a) => /^(?:-g|--global|--dry-run|--package-lock-only|--version|-v|--help|-h)$/.test(a))) return null;
    const writes = verb === null ? tool === 'yarn' : NPM_WRITES.test(verb) || (verb === 'audit' && args.includes('fix'));
    return writes ? linkedModules(where) : null;
  }
  // `git worktree remove` follows the link and empties the shared packages.
  if (tool === 'git') {
    let base = dir, i = 0;
    for (; i < args.length && args[i].startsWith('-'); i += 1) {
      if (args[i] === '-C') base = resolve(base, shellPath(args[(i += 1)] ?? '.'));
      else if (args[i] === '-c') i += 1;
    }
    if (args[i] !== 'worktree' || args[i + 1] !== 'remove') return null;
    for (const a of args.slice(i + 2)) {
      const p = resolve(base, shellPath(a));
      if (!a.startsWith('-') && isLink(`${p}/node_modules`)) return `${p}/node_modules`;
    }
    return null;
  }
  // A recursive delete that goes into the link, or takes a folder that holds one. Removing the link alone (rmdir without /s, rm without -r) is right.
  const recursive = tool === 'rimraf' || (tool === 'rm' && args.some((a) => /^-[a-z]*r|^--recursive$|^-recurse$/i.test(a))) || (/^(?:remove-item|ri|del|erase|rd|rmdir)$/.test(tool) && args.some((a) => /^-r(?:ecurse)?$|^\/s$/i.test(a)));
  if (!recursive) return null;
  for (const a of plain) {
    const p = resolve(dir, shellPath(a));
    if (isLink(`${p}/node_modules`)) return `${p}/node_modules`;
    const m = p.replace(/\\/g, '/').match(/^(.*?\/node_modules)(?:\/|$)/);
    if (m && isLink(m[1])) return m[1];
  }
  return null;
}

export const STOP_BUDGET = 3;
function changedFiles(cwd) {
  const run = (args) => { const r = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 15000 }); return r.status === 0 ? r.stdout.split('\n').map((x) => x.trim()).filter(Boolean) : []; };
  const base = spawnSync('git', ['merge-base', 'HEAD', 'origin/main'], { cwd, encoding: 'utf8', timeout: 5000 });
  const b = base.status === 0 ? base.stdout.trim() : 'HEAD';
  return [...new Set([...run(['diff', '--name-only', b]), ...run(['ls-files', '--others', '--exclude-standard'])])];
}
function runCmd(cmd, args, cwd) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', shell: true, timeout: 240000 });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  const unrunnable = Boolean(r.error) || r.status === null || r.signal != null || r.status === 127 || (r.status !== 0 && /is not recognized as an internal|command not found|ENOENT/i.test(out));
  return { status: r.status ?? 1, out, unrunnable };
}
function typecheckErrorsIn(out, files) {
  const set = new Set(files.map((f) => f.toLowerCase()));
  return String(out).split('\n').filter((l) => {
    const m = /^(.+?)\(\d+,\d+\): error TS\d+/.exec(l.trim());
    return m && set.has(m[1].replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase());
  });
}

/** Stop hook. Fast on purpose: no build. Skips outside a configured project, with stopGate off, without node_modules, or when no .ts file or test changed. */
export function stopCheck(ctx = {}, deps = {}) {
  const cfg = ctx.config ?? DEFAULT_CONFIG;
  const dir = String(ctx.projectDir ?? ctx.cwd ?? '');
  if (!cfg.stopGate || !inProject(dir, cfg)) return null;
  const env = deps.env ?? process.env;
  if (/^(?:off|0|false)$/i.test(String(env.CLAUDE_STOP_GATE ?? '')) || env.CI || env.GITHUB_ACTIONS) return null;
  const exists = deps.exists ?? existsSync;
  if (!exists(join(dir, 'node_modules'))) return null;
  const files = (deps.changed ?? changedFiles)(dir).map((f) => f.replace(/\\/g, '/'));
  const tests = files.filter((f) => TEST_FILE.test(f) && exists(join(dir, f)));
  const wantTypecheck = files.some((f) => /\.(?:ts|tsx|mts|cts)$/.test(f));
  if (!wantTypecheck && !tests.length) return null;
  const run = deps.run ?? runCmd;
  const failed = [];
  if (wantTypecheck) {
    const r = run('npm', ['run', 'typecheck'], dir);
    const mine = r.status !== 0 && !r.unrunnable ? typecheckErrorsIn(r.out, files) : [];
    if (mine.length) failed.push({ cmd: 'npm run typecheck', out: mine.join('\n') });
  }
  if (tests.length) {
    const r = run('node', ['--import', 'tsx', '--test', ...tests], dir);
    if (r.status !== 0 && !r.unrunnable) failed.push({ cmd: `node --import tsx --test ${tests.join(' ')}`, out: r.out });
  }
  const counter = deps.counterFile ?? join(tmpdir(), `claude-stop-gate-${createHash('sha1').update(dir.toLowerCase()).digest('hex').slice(0, 12)}.n`);
  const read = deps.readCount ?? (() => { try { return Number(readFileSync(counter, 'utf8')) || 0; } catch { return 0; } });
  const write = deps.writeCount ?? ((n) => { try { if (n) writeFileSync(counter, String(n)); else rmSync(counter, { force: true }); } catch { /* ignore */ } });
  if (!failed.length) { write(0); return null; }
  const n = read() + 1;
  if (n > STOP_BUDGET) { write(0); return null; }
  write(n);
  const tail = failed.map((f) => `- ${f.cmd}\n${f.out.trim().split('\n').slice(-12).join('\n')}`).join('\n');
  return `Stop blocked (attempt ${n}/${STOP_BUDGET}): these checks are red. Fix them, or after ${STOP_BUDGET} attempts report the failure to ${cfg.escalateTo}.\n${tail}`;
}

// Video pages are read through the official interface only: a command that fetches may not name these hosts. The data
// interface on googleapis.com, and a link written in text, a commit or a test, pass.
const VIDEO_HOST = /(?<![a-z0-9-])(?:youtube\.com|youtube-nocookie\.com|youtu\.be)(?![a-z0-9-]|\.[a-z0-9])/i;
const FETCHER = /^(?:curl|wget|aria2c|yt-dlp|youtube-dl|python[\d.]*|py|node|deno|bun|invoke-webrequest|invoke-restmethod|iwr|irm|start-bitstransfer|agent-browser|firecrawl|playwright|playwright-cli|tsx)$/i;
const SHELL = /^(?:bash|sh|zsh|pwsh|powershell|cmd)$/i;
const PREFIX = /^\s*(?:(?:sudo|nohup|time|env|xargs|then|do|else|rtk(?:\s+(?:bypass|proxy))?|npx|bunx|pnpm\s+(?:dlx|exec)|yarn\s+dlx|npm\s+exec|timeout\s+\S+|\$[\w:]+\s*=|[A-Za-z_]\w*=(?:"[^"]*"|'[^']*'|\S*)|-\S+)(?:\s+|(?<==)\s*)|&\s*)*/i;

/** The command's statements: split on unquoted ; | & line ends and brackets. A heredoc or here-string stays only with a statement that runs code. */
export function statements(command) {
  const bodies = [];
  const keep = (opening, body) => { bodies.push({ opening, body }); return ` \u0001${bodies.length - 1}\u0001 `; };
  const text = String(command ?? '').replace(/\r\n/g, '\n')
    .replace(/^([^\n]*?)<<-?[ \t]*(['"]?)(\w+)\2([^\n]*)\n([\s\S]*?\n)??[ \t]*\3(?=\n|\)|$)/gm, (_, head, q, tag, rest, body) => `${head}${keep(head, body ?? '')}${rest}`)
    // A here-string piped into an interpreter is that interpreter's program.
    .replace(/@(['"])\n([\s\S]*?)\n\1@([^\n]*)/g, (_, q, body, rest) => {
      const runner = /^\s*\|\s*(python[\d.]*|py|node|deno|bun|bash|sh|pwsh|powershell)\b/i.exec(rest)?.[1];
      return runner ? `${runner} ${keep(runner, body)}${rest}` : `${keep('', body)}${rest}`;
    });
  const out = [''];
  let quote = '';
  // The quote each open bracket was written in: "$(...)" goes back into its string when it closes.
  const outer = [];
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) quote = '';
      else if (quote === '"' && ch === '$' && text[i + 1] === '(') { outer.push(quote); quote = ''; out.push(''); i += 1; continue; }
    } else if (ch === '(') { outer.push(''); out.push(''); continue; }
    else if (ch === ')') { quote = outer.pop() ?? ''; out.push(''); continue; }
    else if (ch === '"' || ch === "'") quote = ch;
    else if ((ch === '\\' || ch === '`') && text[i + 1] === '\n') { out[out.length - 1] += ' '; i += 1; continue; }
    else if (';|&\n(){}'.includes(ch) && !(ch === '&' && !out.at(-1).trim())) { out.push(''); continue; }
    out[out.length - 1] += ch;
  }
  return out.map((s) => s.replace(/\u0001(\d+)\u0001/g, (_, n) => {
    const { opening, body } = bodies[Number(n)] ?? { opening: '', body: '' };
    return /\b(?:python[\d.]*|py|node|deno|bun|bash|sh|pwsh|powershell)\b/i.test(`${opening} ${s}`) ? ` ${body}` : ' ';
  }));
}

/** The program a statement runs, without its folder, version or ".exe", and the statement from that program on. */
function program(statement) {
  const rest = statement.replace(PREFIX, '');
  const head = (/^["']?([^\s"']+)/.exec(rest)?.[1] ?? '').split(/[\\/]/).pop().replace(/\.exe$/i, '').replace(/(?<=.)@[\w.-]+$/, '').replace(/^(firecrawl|agent-browser|playwright)-(?:cli|mcp)$/i, '$1');
  return { head, rest };
}

/** The program text handed to a shell, without the quotes around it. */
function shellText({ head, rest }) {
  const inner = /\s(?:-[a-z]*c|-command|\/{1,2}c)\s+([\s\S]+)$/i.exec(rest)?.[1];
  return inner ? inner.trim().replace(/^(["'])([\s\S]*)\1$/, '$2') : rest.slice(head.length);
}

// A fetch from a host that is not ours says who it is: it never carries a browser's user agent. A product name with a
// version number ("Chrome/120") marks one, so a folder such as "Mozilla Firefox/" does not.
const BROWSER = String.raw`(?:Mozilla|Chrome|CriOS|Safari|Firefox|AppleWebKit|Edg|EdgA|OPR)\/\d`;
const AGENT = new RegExp(BROWSER, 'i');
const PS_AGENT = /PSUserAgent\]\s*::/i;
const NET_CODE = /\bfetch\s*\(|\brequests\.\w+\s*\(|\burlopen\b|\burllib\.request\b|\bhttpx\b|\baiohttp\b|\baxios\b|\bhttps?\.(?:get|request)\b|\.goto\s*\(|\b(?:curl|wget)(?:\.exe)?["']?(?:\s*,\s*["']|\s+["']?)(?:-|https?:)|\b(?:iwr|irm|Invoke-WebRequest|Invoke-RestMethod)\b/i;
const INTERPRETER = /^(?:python[\d.]*|py|node|deno|bun|tsx)$/i;
// Program text may hand curl its agent: written as a command, or as a list of arguments.
const CURL_IN_CODE = new RegExp(String.raw`\bcurl\b[^\n]*?\s-[a-zA-Z]*A\s*["']${BROWSER}|["']curl(?:\.exe)?["'][^\]\n]*["']-[a-zA-Z]*A["']\s*,\s*["']${BROWSER}`, 'i');
const NET_OBJECT = /\bNet\.WebClient\b|\bHttpClient\b|\bWebRequest\]\s*::\s*Create|\bWebRequestSession\b/i;
const AGENT_SET = [
  String.raw`user[-_]?agent["'\x60\]]*(?:\s*[:=,]\s*|\s+)(?:[\w$.]*\(\s*)?["'\x60][^"'\x60\n]{0,80}?${BROWSER}`,
  String.raw`\b(?:ua|user_?agent|\w+_ua)\s*=\s*\(?\s*["'\x60]${BROWSER}`,
].map((source) => new RegExp(source, 'i'));
const SHELL_AGENT_SET = new RegExp(String.raw`(?:^|\s)-[a-zA-Z]*[AU]\s*["']${BROWSER}`, 'm');
const RUNNER = /^(?:python[\d.]*|py|node|deno|bun|tsx|bash|sh|zsh|pwsh|powershell)$/i;
// The script is the first argument that is not a switch. Code given in place (-c, -e, -m, -p, -Command, -) is not a file.
const SCRIPT_ARG = /^(?:[ \t]+(?!-(?:[cemp]|-eval|-print|Command)?(?:\s|$))(?:-X[ \t]+\S+|--?(?:import|require|ExecutionPolicy|env-file)[ \t]+\S+|-(?!(?:X|-?(?:import|require|ExecutionPolicy|env-file))(?=\s|$))[\w-]+(?:=\S+)?))*[ \t]+(?:"([^"\n]+\.(?:py|mjs|cjs|js|mts|ts|sh|ps1))"|'([^'\n]+\.(?:py|mjs|cjs|js|mts|ts|sh|ps1))'|([^\s"'<>-][^\s"'<>]*\.(?:py|mjs|cjs|js|mts|ts|sh|ps1)))(?=\s|$)/i;
const SCRIPT_LIMIT = 256 * 1024;

/** Text with the addresses that are not fetched taken out: the page a crawler names inside its agent, Referer and Origin. */
const fetchedPart = (text) => String(text).replace(/\+https?:\/\/[^\s;)"']+/gi, ' ').replace(/(?:^|\s)(?:-e|--referer)(?:\s+|=)?["']?https?:\/\/[^\s"']*/g, ' ').replace(/\b(?:referer|referrer|origin)["']?\s*[:=]\s*["']?https?:\/\/[^\s"']+/gi, ' ');

/** The hosts of the http addresses written in a text. A host held in a variable comes out as it is written. */
function hostsIn(text) {
  return [...fetchedPart(text).matchAll(/https?:\/\/(?:[^\s"'\x60/@]*@)?(\[[^\]]*\]|[^\s"'\x60<>()/?#:;|\\,]+)/gi)].map((m) => m[1].toLowerCase().replace(/\.$/, ''));
}

function ownHost(host, own) {
  if (host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || host === '0.0.0.0' || /^127(?:\.\d{1,3}){3}$/.test(host)) return true;
  return own.some((name) => { const n = name.toLowerCase(); return host === n || host.endsWith(`.${n}`); });
}

/** True unless the addresses in sight are all ours. The nearest text that has any address decides. */
function foreign(own, ...texts) {
  // Where a text has no http address, an own host written bare ("localhost:3000/x") passes.
  const names = ['localhost', '127.0.0.1', ...own].map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const bare = new RegExp(String.raw`(?:^|[\s"'=])(?:[\w-]+\.)*(?:${names})(?=$|[:/\s"'])`, 'i');
  for (const text of texts) {
    const hosts = hostsIn(text);
    if (hosts.length) return hosts.some((host) => !ownHost(host, own));
    if (bare.test(text)) return false;
  }
  // Nothing says where it goes.
  return true;
}

/** True when a script's text sets a browser's agent: written in place, or held in a name that is then given as the agent. */
function setsAgent(text, file) {
  if (AGENT_SET.some((re) => re.test(text))) return true;
  if (/\.(?:sh|ps1)$/i.test(file) && SHELL_AGENT_SET.test(text)) return true;
  const names = [...text.matchAll(new RegExp(String.raw`\b([A-Za-z_]\w*)\s*=\s*\(?\s*["'\x60]${BROWSER}`, 'gi'))].map((m) => m[1]);
  return names.some((name) => new RegExp(String.raw`user[-_]?agent["'\x60\]]*\s*[:=,]\s*\$?\{?${name}\b`, 'i').test(text));
}

/** True when the script file a statement runs sets a browser's agent and fetches from a host that is not ours. */
function scriptSetsBrowserAgent({ head, rest }, command, own, read, cwd, depth) {
  const runner = RUNNER.test(head);
  if (!runner && !/\.(?:ps1|sh|py)$/i.test(head)) return false;
  // A test run, or a check of the syntax only, is not the script's own run.
  if (/\s--test\b/.test(rest) || (/^node$/i.test(head) && /\s(?:--check|-c)\s/.test(rest)) || (SHELL.test(head) && /\s-n\s/.test(rest))) return false;
  // A script run by its own path stands where the program does.
  const after = runner ? rest.slice(rest.search(/\s|$/)) : ` ${rest}`;
  const match = SCRIPT_ARG.exec(after);
  const file = match?.[1] ?? match?.[2] ?? match?.[3];
  // Tests hold agent strings as data.
  if (!file || /\.test\.|(?:^|[\\/])tests?[\\/]/i.test(file) || new RegExp(ENV_FILE).test(` ${file}`)) return false;
  const moved = [...command.matchAll(/(?:^|[;&|\n]\s*)(?:cd|Set-Location|pushd)\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))/gi)].at(-1);
  const base = moved ? resolve(cwd, winPath(moved[1] ?? moved[2] ?? moved[3])) : cwd;
  const text = read(resolve(base, winPath(file)));
  if (!text || !NET_CODE.test(text)) return false;
  // A shell script is read as the commands it holds, one by one: it often sends the agent to one host only.
  if (/\.(?:sh|ps1)$/i.test(file)) return depth < 3 && fetchesAsBrowser(text, { ownHosts: own, cwd: base, read, script: true }, depth + 1);
  return setsAgent(text, file) && foreign(own, `${text}\n${command}`);
}

/** Git Bash writes a drive as /c/...; Node needs c:/... there. */
const winPath = (p) => (process.platform === 'win32' ? p.replace(/^\/([a-z])(?=\/)/i, '$1:') : p);

function readScript(path) {
  try { return statSync(path).size <= SCRIPT_LIMIT ? readFileSync(path, 'utf8') : ''; } catch { return ''; }
}

/** True when the command itself writes a script that sets a browser's agent, and runs it. The file is not there yet. */
function writesAndRunsBrowserScript(command, own) {
  const heredoc = /^([^\n]*?)<<-?[ \t]*['"]?(\w+)['"]?([^\n]*)\n([\s\S]*?)\n[ \t]*\2[ \t]*$/gm;
  const written = [...command.matchAll(heredoc)].map((m) => ({ file: />\s*["']?([^\s"'<>]+\.(?:py|mjs|cjs|js|mts|ts|sh|ps1))\b/i.exec(`${m[1]} ${m[3]}`)?.[1], text: m[4], all: m[0] }));
  return written.some(({ file, text, all }) => {
    if (!file || /\.test\.|(?:^|[\\/])tests?[\\/]/i.test(file)) return false;
    const after = command.slice(command.indexOf(all) + all.length);
    const name = file.split(/[\\/]/).pop().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (!new RegExp(String.raw`(?:^|[\\/\s"'])${name}(?=$|[\s"');|&])`).test(after)) return false;
    if (!statements(after).some((s) => { const { head } = program(s); return RUNNER.test(head) || /\.(?:ps1|sh|py)$/i.test(head); })) return false;
    return setsAgent(text, file) && NET_CODE.test(text) && foreign(own, `${text}\n${command}`);
  });
}

/** True when a command fetches from a host that is not ours with a browser's user agent. */
export function fetchesAsBrowser(command, { ownHosts = [], cwd = '.', read = readScript, script = false } = {}, depth = 0) {
  const whole = String(command ?? '');
  const addresses = new Map([...whole.matchAll(/(?:^|[\s;&|({])\$?([A-Za-z_]\w*)\s*=\s*["']?(?:\$\{\w+:-)?(https?:\/\/[^\s"';}]+)/g)].map((m) => [m[1], m[2]]));
  const named = (statement) => [...statement.matchAll(/\$\{?([A-Za-z_]\w*)/g)].map((m) => addresses.get(m[1]) ?? '').join(' ');
  // In a script file an address that cannot be seen is left to the trace check; on a command line it is refused.
  const away = (statement) => {
    const seen = `${statement} ${named(statement)}`;
    return script ? hostsIn(seen).some((host) => !ownHost(host, ownHosts)) : foreign(ownHosts, seen, whole);
  };
  // Names that hold a browser's agent ($UA, a PowerShell header table), and names that hold an address.
  const held = [...whole.matchAll(new RegExp(String.raw`(?:^|[\s;&|({])\$?(?:(?:env|script|global):)?([A-Za-z_]\w*)\s*\+?=\s*(?:@\{[^}]*?|@?\(\s*|["'][^"'\n]*?)?${BROWSER}`, 'gi'))].map((m) => m[1]);
  held.push(...[...whole.matchAll(new RegExp(String.raw`\bfor\s+(\w+)\s+in\s[^;\n]*?${BROWSER}`, 'gi'))].map((m) => m[1]));
  if (writesAndRunsBrowserScript(whole, ownHosts)) return true;
  const uses = (statement) => held.some((name) => new RegExp(String.raw`(?:\$\{?(?:env:)?|@)${name}\b`, 'i').test(statement));
  // .NET objects are called through methods, so no statement starts with a fetching program.
  if (NET_OBJECT.test(whole) && AGENT_SET.some((re) => re.test(whole)) && foreign(ownHosts, whole)) return true;
  return statements(whole).some((statement) => {
    const parts = program(statement);
    const { head } = parts;
    if (SHELL.test(head) && depth < 3 && !/\s-n\s/.test(parts.rest) && fetchesAsBrowser(shellText(parts), { ownHosts, cwd, read, script }, depth + 1)) return true;
    if (scriptSetsBrowserAgent(parts, whole, ownHosts, read, cwd, depth)) return true;
    if (!FETCHER.test(head)) return false;
    // An address may itself hold a product name ("/Chrome/120/..."): look for the agent outside the addresses.
    const beside = statement.replace(/https?:\/\/[^\s"']+/gi, ' ');
    // An inline header table ("-Headers @{ ... }") is cut off at its brace, so it is read from the whole command.
    // Program text often only handles the string: there it has to be set as the agent, by code that reaches the network.
    const gives = INTERPRETER.test(head)
      ? NET_CODE.test(statement) && (setsAgent(statement, '') || uses(statement) || CURL_IN_CODE.test(statement))
      : AGENT.test(beside) || uses(statement) || (PS_AGENT.test(whole) && /\s-UserAgent\b/i.test(statement))
        || (/\s-Headers\s+@\s*$/i.test(statement) && AGENT_SET.some((re) => re.test(whole)));
    return gives && away(statement);
  });
}

/** True when a fetching command names a video host. */
export function fetchesVideoHost(command, depth = 0) {
  const whole = String(command ?? '');
  if (!VIDEO_HOST.test(whole)) return false;
  if (/\.(?:Download(?:String|File|Data)|OpenRead|Get(?:String|Stream|ByteArray)?Async)\w*\s*\(\s*['"][^'"]*(?:youtube\.com|youtube-nocookie\.com|youtu\.be)/i.test(whole)) return true;
  const held = [...whole.matchAll(/(?:^|[\s;&|({])\$?([A-Za-z_]\w*)\s*=\s*["']?[^\s"';|]*(?:youtube\.com|youtube-nocookie\.com|youtu\.be)/gi)].map((m) => m[1]);
  const uses = (statement) => held.some((name) => new RegExp(String.raw`\$(?:env:)?\{?${name}\b`).test(statement));
  return statements(whole).some((statement) => {
    const parts = program(statement);
    const { head } = parts;
    if (SHELL.test(head) && depth < 3) return fetchesVideoHost(shellText(parts), depth + 1);
    if (!FETCHER.test(head)) return false;
    // "... | xargs curl": the address stands in an earlier statement.
    return VIDEO_HOST.test(statement) || uses(statement) || /\bxargs\b/.test(statement);
  });
}

// Text only: the two fetch rules above read words, so a program that merely handles text (a search, a data script, a file
// being written) would be refused. It passes when every program in the command is one that cannot send a request. Anything
// that cannot be shown to be so stays refused.
const TEXT_TOOL = /^(?:cd|ls|cat|grep|rg|head|tail|cut|echo|printf|sort|uniq|wc|tr|date|pwd|sed|git|for|do|done|if|then|fi|else|test|\[|true|false|sleep|mkdir)$/;
const GIT_READS = /^(?:log|show|grep|status|diff|rev-parse|ls-files|ls-tree|add|commit|push|fetch)$/;
const JS_MODULE = /^(?:node:)?(?:fs|fs\/promises|path|util|url|os|crypto|readline|assert)$/;
const PY_MODULE = /^(?:io|json|re|sys|csv|collections|datetime|pathlib|unicodedata|glob|difflib|itertools|hashlib|math|time|string|textwrap)$/;
const JS_REACH = /\bfetch(?![-\w])|\b(?:eval|Function|WebSocket|XMLHttpRequest|EventSource|globalThis|global|constructor|Reflect|createRequire|getBuiltinModule|mainModule|dlopen|binding)\b|\bprocess\s*\[|\brequire\b(?!\s*\(\s*['"])|\bexport\b[^;\n]*\bfrom\s*['"]|\\u00[4-7]|\\x[4-7]/;
const PY_REACH = /(?<![.\w])compile\b|\b(?:eval|exec|getattr|globals|locals|vars|breakpoint|system|popen|startfile|fork|spawn\w*|execv\w*|builtins)\b|__(?!(?:name|main|file)__)\w+__|\.(?:os|sys|modules)\b|\bfrom\s+\w+\s+import\s+[^\n;]*\b(?:os|sys|modules)\b/;

function offlineJs(source) {
  const code = source.replace(/^\s*\/\/.*$/gm, '');
  if (JS_REACH.test(code)) return false;
  const imports = [...code.matchAll(/\bimport\s+(?:[\w*{}\s,$]+?\s+from\s+)?['"]([^'"]+)['"]|\bimport\.meta\b/g)];
  if (imports.length !== (code.match(/\bimport\b/g) ?? []).length) return false;
  const required = [...code.matchAll(/\brequire\s*\(\s*['"]([^'"]*)['"]\s*\)/g)];
  if (required.length !== (code.match(/\brequire\b/g) ?? []).length) return false;
  return [...imports, ...required].every((m) => m[1] === undefined || JS_MODULE.test(m[1]));
}

function offlinePython(code) {
  if (PY_REACH.test(code)) return false;
  const imports = [...code.matchAll(/(?<![\w.])(?:from[ \t]+([\w.]+)[ \t]+import\b|import[ \t]+([\w.]+(?:[ \t]+as[ \t]+\w+)?(?:[ \t]*,[ \t]*[\w.]+(?:[ \t]+as[ \t]+\w+)?)*))/g)];
  if (imports.length !== (code.match(/\bimport\b/g) ?? []).length) return false;
  return imports.every((m) => (m[1] ?? m[2]).split(',').every((name) => PY_MODULE.test(name.trim().split(/[ \t]/)[0].split('.')[0])));
}

/** node or python with its program in sight: given with -c or -e, in a here-document, or in a script file that can be read. */
function offlineProgram({ head, rest }, { whole, bodies, read, cwd }) {
  const python = /^(?:python[\d.]*|py)$/i.test(head);
  const offline = python ? offlinePython : offlineJs;
  const args = rest.slice(rest.search(/\s|$/));
  const given = (python ? /^(?:\s+-[IBu])*\s+-c\s+([\s\S]+)$/ : /^(?:\s+--input-type=\w+)?\s+(?:-e|-p|--eval|--print)\s+([\s\S]+)$/).exec(args)?.[1];
  // In double quotes the shell puts values into the program before it runs, so it is not the program that will run.
  if (given !== undefined) return !/^"[^"]*\$/.test(given) && offline(given);
  const body = bodies.find((b) => b.trim() && args.trim().endsWith(b.trim()));
  if (body !== undefined) return /^(?:\s*-[IBu])*(?:\s*-(?:[ \t]+[^-\s]\S*)*)?\s*$/.test(args.trim().slice(0, -body.trim().length)) && offline(body);
  const match = (python ? /^(?:\s+-[IBu])*\s+/ : /^\s+/).exec(args);
  const file = match && /^(?:"([^"\n]+\.(?:py|mjs|cjs|js))"|'([^'\n]+\.(?:py|mjs|cjs|js))'|([^\s"'<>$-][^\s"'<>$]*\.(?:py|mjs|cjs|js)))(?=\s|$)/.exec(args.slice(match[0].length));
  const name = file?.[1] ?? file?.[2] ?? file?.[3];
  if (!name || python !== /\.py$/i.test(name)) return false;
  // A program in this command that names the script may be writing it: what is on disk now is then not what will run.
  if (bodies.some((b) => b.includes(name.split(/[\\/]/).pop()))) return false;
  const moved = [...whole.matchAll(/(?:^|[;&|\n]\s*)(?:cd|pushd)\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))/g)].at(-1);
  const base = moved ? resolve(cwd, winPath(moved[1] ?? moved[2] ?? moved[3])) : cwd;
  const text = read(resolve(base, winPath(name)));
  return Boolean(text) && offline(text);
}

/** True when no program in the command can send a request. Bash only. */
export function sendsNothing(command, { cwd = '.', read = readScript } = {}) {
  const whole = String(command ?? '').replace(/\r\n/g, '\n');
  const bodies = [];
  let expands = false;
  const bare = whole.replace(/<<-?[ \t]*(['"]?)(\w+)\1([^\n]*)\n([\s\S]*?\n)??[ \t]*\2(?=\n|\)|$)/g, (_, quote, tag, after, body = '') => {
    if (!quote && /\$\(|\x60/.test(body)) expands = true;
    bodies.push(body);
    return after;
  });
  if (expands || /(?:^|\s)#[^\n]*["']/.test(bare) || /\x60/.test(bare.replace(/'[^']*'/g, "''"))) return false;
  const shell = bare.replace(/'[^']*'|"(?:\\[\s\S]|[^"\\])*"/g, '""');
  if (/<|\bxargs\b|\b(?:NODE_OPTIONS|NODE_PATH|PATH|PYTHON\w*)=/.test(shell)) return false;
  // Output into a script, or into a file whose name is not in sight; a program that takes its text from a pipe.
  if (/>{1,2}\s*(?:""|\$|[^\s;|&]*\.(?:mjs|cjs|js|mts|ts|py|sh|ps1)\b)/.test(shell)) return false;
  if (/\|\s*(?:python[\d.]*|py|node)\b(?![^|;&\n]*\s-[ce]\b)/.test(shell)) return false;
  return statements(whole).every((statement) => {
    const parts = program(statement);
    const { head, rest } = parts;
    // an assignment on its own runs nothing
    if (!head || /^\s*[A-Za-z_]\w*=(?:"[^"]*"|'[^']*'|[^\s"']*)\s*$/.test(statement)) return true;
    if (/^(?:python[\d.]*|py|node)$/i.test(head)) return offlineProgram(parts, { whole, bodies, read, cwd });
    if (head === 'export') return /^export\s+MSYS_NO_PATHCONV=1\s*$/.test(rest.trim());
    if (!TEXT_TOOL.test(head)) return false;
    if (head === 'sed') return !/\s-[a-zA-Z]*i|--in-place/.test(rest);
    if (head === 'git') return GIT_READS.test(/^git(?:\s+-C\s+(?:"[^"]*"|\S+))?\s+([\w-]+)/.exec(rest)?.[1] ?? '');
    return true;
  });
}

/** @returns {string | null} the reason when the call must be blocked, otherwise null */
const linkedRefusal = (linked) => `${linked.replace(/\\/g, '/')} is a link to the shared packages; an install, prune, recursive delete or worktree remove here empties them for every worktree. Remove the link first with: cmd /c rmdir <tree>\\node_modules`;

export const INTERNAL_ERROR = 'the guard had an internal error, stop and tell SA';

/**
 * The one safety net around every rule: an error refuses the call.
 * ctx.probe(name), for tests only, runs at the start of an inner check; all it can do is make that check fail.
 * @returns {string | null} the reason when the call must be blocked, otherwise null
 */
export function check(toolName, toolInput = {}, ctx = {}) {
  faults = 0;
  try {
    const reason = rules(toolName, toolInput, ctx);
    return reason ?? (faults ? INTERNAL_ERROR : null);
  } catch {
    return INTERNAL_ERROR;
  }
}

function rules(toolName, toolInput, ctx) {
  const step = (name, fn) => () => { ctx.probe?.(name); return fn(); };
  const cfg = ctx.config ?? DEFAULT_CONFIG;
  const t = String(toolName ?? '');
  if (EDIT_TOOLS.has(t)) {
    return attempt(step('forbidden', () => forbiddenPathBlock(t, toolInput, ctx)), null) ?? attempt(step('testEdit', () => testEditBlock(t, toolInput, ctx)), null);
  }
  if (t === 'Read' || t === 'Grep') {
    ctx.probe?.('read');
    const p = String(toolInput.file_path ?? toolInput.path ?? '');
    const g = String(toolInput.glob ?? '');
    if (new RegExp(ENV_FILE).test(` ${p}`) || /(^|[\\/])\.env(\.|$)/.test(g)) return 'reading .env files is not allowed. Ask the user to run the command and paste the output.';
    return null;
  }
  if (t !== 'Bash' && t !== 'PowerShell') return null;
  const cmd = String(toolInput.command ?? '');
  if (!cmd) return null;
  // First of all rules, on the command as it came: nothing read or trimmed it yet.
  const earlier = step('earlier', () => earlierCheck(cmd, ctx.cwd ?? ctx.projectDir));
  const early = either(earlier, () => null);
  if (early) return linkedRefusal(early);
  // The "&" or "|" of a redirect (&>, >&, <&, >|) does not end a command: without it the rules below see the whole argument list.
  // A line end does end one, unless it is quoted or continued with \ or `.
  const lines = cmd.replace(/"(?:\\[^]|[^"\\])*"|'[^']*'|(?<![\\`]\r?)\r?\n/g, (m) => (/^["']/.test(m) ? m : ' ; '));
  const c = lines.replace(/&>>?|>>?&|<&|>\|/g, ' > ').replace(/\s+/g, ' ');
  const fullDir = norm(ctx.projectDir ?? ctx.cwd ?? '');
  const dir = basename(fullDir);
  const inside = inProject(fullDir, cfg);

  const textOnly = () => t === 'Bash' && sendsNothing(cmd, { cwd: ctx.cwd ?? fullDir, read: ctx.readScript });
  if (attempt(step('video', () => fetchesVideoHost(cmd) && !textOnly()), false)) return 'this video site may be read only through its official interface; use the official API.';
  const asBrowser = attempt(step('browser', () => fetchesAsBrowser(cmd, { ownHosts: cfg.ownHosts, cwd: ctx.cwd ?? fullDir, read: ctx.readScript }) && !textOnly()), false);
  if (asBrowser) return "a request to a site that is not ours may not pretend to be a browser; use the user agent data-research-bot/1.0, and if the site refuses that, record the refusal and use another source.";
  if (attempt(step('wiki', () => cfg.blockWikiRawUrl && wikiRawUrl(cmd)), false)) return 'use api.php or /wiki/ HTML: index.php action=raw/action=render on wikipedia.org is not allowed.';

  const git = (re) => new RegExp(String.raw`\bgit(?:\s+-[cC]\s+\S+|\s+--\S+)*\s+` + re).test(c);
  if (git(String.raw`reset\b[^;&|]*--hard`)) return 'git reset --hard discards work.';
  if (git(String.raw`clean\b`) && !/\bclean\b[^;&|]*(?:\s-\w*n\w*\b|--dry-run)/.test(c)) return 'git clean deletes files; only a dry run (-n) is allowed.';
  if (git(String.raw`worktree\s+remove\b[^;&|]*(?:--force\b|\s-[a-zA-Z]*f[a-zA-Z]*\b)`)) return `git worktree remove --force can delete uncommitted work. Remove without --force; if git refuses, send ${cfg.escalateTo} the path.`;
  if (git(String.raw`push\b[^;&|]*(?:--force\b|--force-with-lease|--force-if-includes|\s-[a-zA-Z]*f[a-zA-Z]*\b|\s\+\S)`)) return 'force push is not allowed.';
  if (inside && !cfg.pushProtectedAllowedDirs.includes(dir) && cfg.protectedBranches.length) {
    const names = cfg.protectedBranches.map((b) => b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
    if (git(String.raw`push\b[^;&|]*(?:\s--mirror\b|\s--all\b|(?:^|[\s:+"'])(?:refs/heads/)?(?:${names})(?=["'\s]|$|[;&|)]))`)) return `only ${cfg.escalateTo} pushes ${cfg.protectedBranches.join('/')}: open a PR from a feature branch instead.`;
    if (new RegExp(String.raw`\bgh\s+api\b[^;&|]*refs\/heads\/(?:${names})\b`).test(c) && /(?:-X\s*(?:PATCH|PUT|DELETE|POST)|--method\b|\s-[fF]\s)/.test(c)) return `only ${cfg.escalateTo} writes ${cfg.protectedBranches.join('/')} refs: open a PR from a feature branch instead.`;
  }
  if (inside && !cfg.mergeAllowedDirs.includes(dir)) {
    const msg = `only ${cfg.escalateTo} merges PRs: open the PR and stop; report the PR number.`;
    if (/\bgh\b[^;&|]*\bpr\s+merge\b/.test(c)) return msg;
    if (/\bgh\s+api\b[^;&|]*\/pulls\/\d+\/merge\b/.test(c) && /(?:-X\s*\w+|--method\b|\s-[fF]\s|--(?:raw-)?field\b)/.test(c)) return msg;
  }
  if (git(String.raw`branch\b[^;&|]*(?:\s-[a-zA-Z]*D[a-zA-Z]*\b|--delete\s+--force|--force\s+--delete)`)) return `git branch -D force-deletes a branch. Send ${cfg.escalateTo} a candidate list instead.`;
  // `checkout -- <path starting with a dot>` is refused, except when every path is a named file or folder below .scratch/ (no "..", no glob, not .scratch/ itself).
  const scratchPath = String.raw`\.scratch\/\w(?:(?!\.\.)[\w.\/-])*`;
  if (git(String.raw`checkout\b[^;&|]*(?:\s-[a-zA-Z]*f[a-zA-Z]*\b|--force\b|\s--\s+(?!${scratchPath}(?:\s+${scratchPath})*\s*(?:$|;|\||&&))\.|\s\.(?:\s|$))`) || git(String.raw`restore\b[^;&|]*(?:\s\.(?:\s|$)|--source\b[^;&|]*\s\.(?:\s|$))`)) return 'checkout -f / checkout . / restore . discard working-tree changes.';
  if (git(String.raw`switch\b[^;&|]*(?:\s-[a-zA-Z]*f[a-zA-Z]*\b|--force\b|--discard-changes\b)`)) return 'git switch -f / --discard-changes discards working-tree changes.';

  ctx.probe?.('git');
  const linked = either(earlier, step('newer', () => newerCheck(cmd, ctx.cwd ?? ctx.projectDir, t)));
  if (linked) return linkedRefusal(linked);

  if (new RegExp(ENV_FILE).test(` ${c}`) && new RegExp(READ_VERB, 'i').test(c)) return 'reading .env files is not allowed. Ask the user to run the command and paste the output.';
  if (new RegExp(ENV_FILE).test(` ${c}`) && new RegExp(ENV_ARG_VERB, 'i').test(c)) return 'naming the .env file in --env-file, copy, move or file-reader calls is not allowed. Ask the user to run the command.';

  if ((t === 'PowerShell' || /\b(?:pwsh|powershell)\b/i.test(c)) && attempt(step('powershell', () => powershellEnvRead(cmd)), false)) return 'reading .env files is not allowed. Ask the user to run the command and paste the output.';

  if (inside) {
    for (const rule of cfg.portRules) {
      let dirRe;
      try { dirRe = new RegExp(rule.dirPattern, 'i'); } catch { faults += 1; continue; }
      if (!dirRe.test(dir)) continue;
      const ports = rule.blockedPorts.join('|');
      if (new RegExp(String.raw`(?:--port[ =]|-p[ =]?|PORT=|localhost:|127\.0\.0\.1:|0\.0\.0\.0:|:)(?:${ports})\b`).test(c)) return rule.message;
    }
  }
  return null;
}

/**
 * The config for a live call. Missing, unparseable or partly ignored: the strictest project rules, on the whole project
 * folder (pushing protected branches, merging and editing tracked tests are then refused), and broken = true.
 */
export function hookConfig(projectDir, deps = {}) {
  const read = deps.read ?? ((p) => readFileSync(p, 'utf8'));
  try {
    const raw = JSON.parse(read(join(String(projectDir), CONFIG_PATH)));
    const config = normalizeConfig(raw);
    const ignored = (k) => k in raw && (k === 'portRules' ? config[k].length !== raw[k].length : config[k] !== raw[k]);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(DEFAULT_CONFIG).some(ignored)) throw new Error('bad config');
    for (const rule of config.portRules) new RegExp(rule.dirPattern, 'i');
    return { config, broken: false };
  } catch {
    return { config: { ...DEFAULT_CONFIG, checkoutRoots: [String(projectDir)], testEditDeny: true, blockWikiRawUrl: true }, broken: true };
  }
}

/** True when the event has the shape the rules read. */
function readable(ev) {
  if (!ev || typeof ev !== 'object') return false;
  if (ev.hook_event_name === 'Stop') return true;
  const input = ev.tool_input;
  if (typeof ev.tool_name !== 'string' || !input || typeof input !== 'object') return false;
  return !/^(?:Bash|PowerShell)$/.test(ev.tool_name) || typeof input.command === 'string';
}

function refuse(text) {
  process.stderr.write(`${text}\n`);
  process.exit(2);
}

async function main() {
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  let ev;
  try { ev = JSON.parse(raw); } catch { refuse(INTERNAL_ERROR); }
  if (!readable(ev)) refuse(INTERNAL_ERROR);
  const projectDir = process.env.CLAUDE_PROJECT_DIR ?? ev.cwd ?? process.cwd();
  const { config, broken } = hookConfig(projectDir);
  if (ev.hook_event_name === 'Stop') {
    let msg = null;
    try { msg = stopCheck({ cwd: ev.cwd, projectDir: process.env.CLAUDE_PROJECT_DIR, config }); } catch { process.exit(0); }
    if (msg) { process.stderr.write(`${msg}\n`); process.exit(2); }
    process.exit(0);
  }
  let reason = null;
  reason = check(ev.tool_name, ev.tool_input, { cwd: ev.cwd, projectDir, config });
  if (reason === INTERNAL_ERROR) refuse(reason);
  if (reason) {
    const note = broken ? " (The guard's project config is missing or broken: stop and tell SA.)" : '';
    refuse(`BLOCKED by project guardrail: ${reason} If this is really needed, ask ${config.escalateTo}.${note}`);
  }
  process.exit(0);
}

if (process.argv[1] && /guardrails\.mjs$/.test(process.argv[1].replace(/\\/g, '/'))) main().catch(() => refuse(INTERNAL_ERROR));
