#!/usr/bin/env node
// Claude Code guardrail hook, shared across projects. Per-project policy lives in
// <project>/.agents/guardrails.config.json (see config.example.json); this file holds no project names.
// Always blocks (every project): git reset --hard, git clean (except a dry run), force push, git branch -D,
//   git worktree remove --force, git checkout/restore/switch that discards the working tree, reading or naming .env files.
// Blocks by config: pushing protected branches (except from allowed worktree folder names), merging PRs (same),
//   editing forbidden paths, editing an existing tracked test file the ticket did not list, ports per worktree-name pattern.
// Stop hook (config stopGate): red `npm run typecheck` or red changed tests block finishing, at most STOP_BUDGET times in a row.
// Fails open: bad stdin JSON, a bad config, a crash or a missing `node` leave the call allowed (exit codes other than 2 never block).
// It only ever ADDS blocks. Exit 2 + stderr = block; exit 0 = allow. No network, no secrets read.
// Input: Claude Code hook JSON on stdin ({ tool_name, tool_input, cwd, hook_event_name }).
import { basename, dirname, join, resolve } from 'node:path';
import { existsSync, lstatSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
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
});

/** Merge a parsed config over the defaults; unknown keys are ignored, wrong types fall back to the default. */
export function normalizeConfig(raw) {
  const out = { ...DEFAULT_CONFIG };
  if (!raw || typeof raw !== 'object') return out;
  const arr = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string');
  for (const k of ['checkoutRoots', 'protectedBranches', 'pushProtectedAllowedDirs', 'mergeAllowedDirs', 'forbiddenPaths', 'forbiddenPathsExemptDirs']) {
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

/** True when the text holds a *.wikipedia.org URL on index.php with action=raw or action=render. */
export function wikiRawUrl(text) {
  const s = String(text ?? '').replace(/%([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
  return /wikipedia\.org[^\s'"`]*index\.php[^\s'"`]*[?&]action\s*=\s*(?:raw|render)\b/i.test(s);
}

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const TEST_FILE = /(?:^|\/)tests\/[^/]+\.test\.(?:ts|mts|cts|js|mjs|cjs)$/;
function gitTracked(file, cwd) {
  try { return spawnSync('git', ['ls-files', '--error-unmatch', '--', file], { cwd, stdio: 'ignore', timeout: 5000 }).status === 0; } catch { return false; }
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

// LINKED-INSTALL-01 (Index incident 2026-12-24 05:10): a worktree's node_modules is a link to the shared packages of the main checkout.
// An install, prune or recursive delete there empties the packages of EVERY worktree.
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
export function linkedInstall(command, cwd) {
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

/** Words and separators of a command line; a quoted part belongs to its word, so a separator or a flag inside a message is not taken for one. */
function shellWords(text) {
  const out = [];
  let word = null;
  for (const [t] of String(text ?? '').matchAll(/"(?:\\[^]|[^"\\])*"|'[^']*'|\\\r?\n|`\r?\n|\d*>>?&?\d*|&>>?|[;&|\n()]|[^\S\n]+|[^\s"';&|()>]+/g)) {
    if (/^(?:[;&|\n()]|\\\r?\n|`\r?\n|\d*>>?&?\d*|&>>?|\s+)$/.test(t)) {
      if (word !== null) out.push(word);
      word = null;
      if (/^[;&|\n()]$/.test(t)) out.push(null); // a new command starts
    } else word = (word ?? '') + (/^["']/.test(t) ? t.slice(1, -1) : t);
  }
  if (word !== null) out.push(word);
  return out;
}
const SHORT_WITH_VALUE = 'mFCct'; // git commit: the rest of the word, or the next word, is the value
/** True for git commit --no-verify (also -n, alone or in a group such as -nm, and git's shortened spellings) and git push --no-verify. */
export function skipsGitHooks(command, depth = 0) {
  const cmds = [[]];
  // Text bodies are not commands: heredocs (the rest of the opening line stays, it can hold one) and PowerShell here-strings.
  const code = String(command ?? '').replace(/\r\n/g, '\n')
    .replace(/<<-?[ \t]*(['"]?)(\w+)\1([^\n]*)\n(?:[\s\S]*?\n)??[ \t]*\2(?=\n|\)|$)/g, ' $3\n').replace(/@(['"])\n[\s\S]*?\n\1@/g, ' X ');
  for (const w of shellWords(code)) { if (w === null) cmds.push([]); else cmds.at(-1).push(w); }
  for (const w of cmds) {
    // a command handed to another shell: bash -c "...", pwsh -Command "...", cmd /c ...
    const sh = w.findIndex((x) => /(?:^|[\\/])(?:bash|sh|zsh|pwsh|powershell|cmd)(?:\.exe)?$/i.test(x));
    const at = sh < 0 ? -1 : w.findIndex((x, i) => i > sh && /^(?:-[a-z]*c|-command|\/{1,2}c)$/i.test(x));
    if (at > 0 && depth < 3 && skipsGitHooks(w.slice(at + 1).join(' '), depth + 1)) return true;
    const g = w.findIndex((x) => /(?:^|[\\/])git(?:\.exe)?$/i.test(x));
    if (g < 0) continue;
    let i = g + 1;
    while (i < w.length && w[i].startsWith('-')) i += /^(?:-C|-c|--git-dir|--work-tree|--namespace|--exec-path|--config-env)$/.test(w[i]) ? 2 : 1;
    const verb = w[i];
    if (verb !== 'commit' && verb !== 'push') continue;
    for (i += 1; i < w.length && w[i] !== '--'; i += 1) {
      const a = w[i];
      if (/^--no-v(?:e(?:r(?:i(?:f(?:y)?)?)?)?)?$/.test(a)) return true;
      if (verb !== 'commit') continue; // git push -n is only a dry run
      if (/^--(?:message|file|author|date|template|cleanup|fixup|squash|trailer|reuse-message|reedit-message)$/.test(a)) { i += 1; continue; }
      if (!/^-[a-zA-Z]/.test(a)) continue;
      for (let k = 1; k < a.length; k += 1) {
        if (a[k] === 'n') return true;
        if (SHORT_WITH_VALUE.includes(a[k])) { if (k === a.length - 1) i += 1; break; }
        if ('Su'.includes(a[k])) break; // an optional value, only in the same word
      }
    }
  }
  return false;
}

/** @returns {string | null} the reason when the call must be blocked, otherwise null */
export function check(toolName, toolInput = {}, ctx = {}) {
  const cfg = ctx.config ?? DEFAULT_CONFIG;
  const t = String(toolName ?? '');
  if (EDIT_TOOLS.has(t)) return forbiddenPathBlock(t, toolInput, ctx) ?? testEditBlock(t, toolInput, ctx);
  if (t === 'Read' || t === 'Grep') {
    const p = String(toolInput.file_path ?? toolInput.path ?? '');
    const g = String(toolInput.glob ?? '');
    if (new RegExp(ENV_FILE).test(` ${p}`) || /(^|[\\/])\.env(\.|$)/.test(g)) return 'reading .env files is not allowed. Ask the user to run the command and paste the output.';
    return null;
  }
  if (t !== 'Bash' && t !== 'PowerShell') return null;
  const cmd = String(toolInput.command ?? '');
  if (!cmd) return null;
  // The "&" or "|" of a redirect (&>, >&, <&, >|) does not end a command: without it the rules below see the whole argument list.
  // A line end does end one, unless it is quoted or continued with \ or `.
  const lines = cmd.replace(/"(?:\\[^]|[^"\\])*"|'[^']*'|(?<![\\`]\r?)\r?\n/g, (m) => (/^["']/.test(m) ? m : ' ; '));
  const c = lines.replace(/&>>?|>>?&|<&|>\|/g, ' > ').replace(/\s+/g, ' ');
  const fullDir = norm(ctx.projectDir ?? ctx.cwd ?? '');
  const dir = basename(fullDir);
  const inside = inProject(fullDir, cfg);

  if (cfg.blockWikiRawUrl && wikiRawUrl(cmd)) return 'use api.php or /wiki/ HTML: index.php action=raw/action=render on wikipedia.org is not allowed.';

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
  if (skipsGitHooks(cmd)) return '--no-verify (git commit -n) skips the checks that protect the tests and the secrets. Fix what the check reports; if the check itself is wrong, tell the merger.';
  if (git(String.raw`branch\b[^;&|]*(?:\s-[a-zA-Z]*D[a-zA-Z]*\b|--delete\s+--force|--force\s+--delete)`)) return `git branch -D force-deletes a branch. Send ${cfg.escalateTo} a candidate list instead.`;
  // `checkout -- <path starting with a dot>` is refused, except when every path is a named file or folder below .scratch/ (no "..", no glob, not .scratch/ itself).
  const scratchPath = String.raw`\.scratch\/\w(?:(?!\.\.)[\w.\/-])*`;
  if (git(String.raw`checkout\b[^;&|]*(?:\s-[a-zA-Z]*f[a-zA-Z]*\b|--force\b|\s--\s+(?!${scratchPath}(?:\s+${scratchPath})*\s*(?:$|;|\||&&))\.|\s\.(?:\s|$))`) || git(String.raw`restore\b[^;&|]*(?:\s\.(?:\s|$)|--source\b[^;&|]*\s\.(?:\s|$))`)) return 'checkout -f / checkout . / restore . discard working-tree changes.';
  if (git(String.raw`switch\b[^;&|]*(?:\s-[a-zA-Z]*f[a-zA-Z]*\b|--force\b|--discard-changes\b)`)) return 'git switch -f / --discard-changes discards working-tree changes.';

  const linked = linkedInstall(cmd, ctx.cwd ?? ctx.projectDir);
  if (linked) return `${linked.replace(/\\/g, '/')} is a link to the shared packages; an install, prune or recursive delete here empties them for every worktree (LINKED-INSTALL-01). Remove the link first with: cmd /c rmdir <tree>\\node_modules`;

  if (new RegExp(ENV_FILE).test(` ${c}`) && new RegExp(READ_VERB, 'i').test(c)) return 'reading .env files is not allowed. Ask the user to run the command and paste the output.';
  if (new RegExp(ENV_FILE).test(` ${c}`) && new RegExp(ENV_ARG_VERB, 'i').test(c)) return 'naming the .env file in --env-file, copy, move or file-reader calls is not allowed. Ask the user to run the command.';

  if (inside) {
    for (const rule of cfg.portRules) {
      let dirRe;
      try { dirRe = new RegExp(rule.dirPattern, 'i'); } catch { continue; }
      if (!dirRe.test(dir)) continue;
      const ports = rule.blockedPorts.join('|');
      if (new RegExp(String.raw`(?:--port[ =]|-p[ =]?|PORT=|localhost:|127\.0\.0\.1:|0\.0\.0\.0:|:)(?:${ports})\b`).test(c)) return rule.message;
    }
  }
  return null;
}

async function main() {
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  let ev;
  try { ev = JSON.parse(raw); } catch { process.exit(0); }
  const projectDir = process.env.CLAUDE_PROJECT_DIR ?? ev.cwd;
  const config = loadConfig(projectDir);
  if (ev.hook_event_name === 'Stop') {
    let msg = null;
    try { msg = stopCheck({ cwd: ev.cwd, projectDir: process.env.CLAUDE_PROJECT_DIR, config }); } catch { process.exit(0); }
    if (msg) { process.stderr.write(`${msg}\n`); process.exit(2); }
    process.exit(0);
  }
  let reason = null;
  try { reason = check(ev.tool_name, ev.tool_input, { cwd: ev.cwd, projectDir: process.env.CLAUDE_PROJECT_DIR, config }); } catch { process.exit(0); }
  if (reason) {
    process.stderr.write(`BLOCKED by project guardrail: ${reason} If this is really needed, ask ${config.escalateTo}.\n`);
    process.exit(2);
  }
  process.exit(0);
}

if (process.argv[1] && /guardrails\.mjs$/.test(process.argv[1].replace(/\\/g, '/'))) main();
