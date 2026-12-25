#!/usr/bin/env node
// Claude Code guardrail hook, shared across projects. Per-project policy lives in
// <project>/.agents/guardrails.config.json (see config.example.json); this file holds no project names.
// Always blocks (every project): git reset --hard, git clean (except a dry run), force push, git branch -D,
//   git worktree remove --force, git checkout/restore/switch that discards the working tree, reading or naming .env files.
// Blocks by config: pushing protected branches (except from allowed worktree folder names), merging PRs (same),
//   editing forbidden paths, editing a test that is on origin/main (or unreadable) and not listed by the ticket, ports per worktree-name pattern.
// Stop hook (config stopGate): red `npm run typecheck` or red changed tests block finishing, at most STOP_BUDGET times in a row.
// Fails open: bad stdin JSON, a bad config, a crash or a missing `node` leave the call allowed (exit codes other than 2 never block).
// It only ever ADDS blocks. Exit 2 + stderr = block; exit 0 = allow. No network, no secrets read.
// Input: Claude Code hook JSON on stdin ({ tool_name, tool_input, cwd, hook_event_name }).
import { basename, dirname, join, resolve } from 'node:path';
import { existsSync, readFileSync, writeFileSync, rmSync, realpathSync, statSync } from 'node:fs';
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
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/i;
const MAIN = 'origin/main';
const fold = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);

/** Real path with links and `..` resolved; the part that does not exist yet is appended as written. */
function realTarget(path) {
  let head = path;
  const tail = [];
  for (;;) {
    try { return { full: norm(join(realpathSync.native(head), ...tail)), dir: tail.length ? realpathSync.native(head) : dirname(realpathSync.native(head)), tail: tail.slice(0, -1) }; } catch {
      const up = dirname(head);
      if (up === head) return { full: norm(path), dir: head, tail: tail.slice(0, -1) };
      tail.unshift(basename(head));
      head = up;
    }
  }
}

/**
 * Where a test file stands against origin/main as last fetched (nothing is fetched here):
 * 'main' = on main (or a renamed/copied main test), 'free' = new, 'stop' = it cannot be told.
 */
export function testStanding(path) {
  const target = realTarget(path);
  const git = (...args) => {
    // Generous: a slow answer on a busy machine must not turn every new test into a stop.
    const r = spawnSync('git', ['-C', target.dir, ...args], { encoding: 'utf8', timeout: 30000, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C' } });
    if (r.error || r.status === null) throw new Error('git did not answer');
    return r;
  };
  const out = (...args) => { const r = git(...args); if (r.status !== 0) throw new Error(`git ${args[0]} failed`); return r.stdout; };
  try {
    const prefix = git('rev-parse', '--show-prefix', '--show-toplevel');
    if (prefix.status !== 0) return /not a git repository/i.test(prefix.stderr) ? { state: 'free', full: target.full } : { state: 'stop', full: target.full };
    const [below, top] = prefix.stdout.split('\n').map((x) => x.trim());
    const rel = `${below}${[...target.tail, basename(target.full)].join('/')}`;
    const tests = new Map(); // folded path -> blob
    const mainTests = [];
    for (const entry of out('ls-tree', '-r', '-z', '--full-tree', MAIN).split('\0')) {
      const tab = entry.indexOf('\t');
      const file = entry.slice(tab + 1);
      if (tab > 0 && TEST_FILE.test(file)) mainTests.push(file);
      if (tab > 0 && (TEST_FILE.test(file) || fold(file) === fold(rel))) tests.set(fold(file), entry.slice(0, tab).split(' ')[2]);
    }
    if (tests.has(fold(rel))) return { state: 'main', full: target.full };
    // Renamed since the branch left main (staged or committed) ...
    const base = out('merge-base', 'HEAD', MAIN).trim();
    const changes = out('diff', '-M', '--name-status', '-z', base).split('\0');
    for (let i = 0; i + 1 < changes.length; i += /^[RC]/.test(changes[i]) ? 3 : 2) {
      if (/^[RC]/.test(changes[i]) && fold(changes[i + 2]) === fold(rel) && tests.has(fold(changes[i + 1]))) return { state: 'main', full: target.full };
    }
    // ... or moved/copied by hand and still byte for byte a test of main.
    if (existsSync(target.full) && statSync(target.full).size > 0) {
      const blob = out('hash-object', `--path=${rel}`, '--', target.full).trim();
      if ([...tests.values()].includes(blob)) return { state: 'main', full: target.full };
    }
    return { state: 'free', full: target.full, repo: { top, base, mainTests } };
  } catch {
    return { state: 'stop', full: target.full };
  }
}

/**
 * Test files the branch had at its merge base with origin/main that are now gone from HEAD or from the working tree:
 * moved or deleted by hand. The merge base, not the tip, so a branch that is only behind main is not stopped.
 * Throws when git cannot tell.
 */
export function goneTests({ top, base, mainTests }) {
  const git = (...args) => {
    const r = spawnSync('git', ['-C', top, ...args], { encoding: 'utf8', timeout: 30000, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C' } });
    if (r.error || r.status === null) throw new Error('git did not answer');
    return r;
  };
  const out = (...args) => { const r = git(...args); if (r.status !== 0) throw new Error(`git ${args[0]} failed`); return r.stdout; };
  const tests = (rev) => out('ls-tree', '-r', '-z', '--name-only', '--full-tree', rev).split('\0').filter((x) => TEST_FILE.test(x));
  const atBase = new Set(mainTests);
  const since = out('diff', '--no-renames', '--name-status', '-z', base, MAIN).split('\0');
  for (let i = 0; i + 1 < since.length; i += 2) {
    if (since[i] === 'A') atBase.delete(since[i + 1]);
    else if (since[i] === 'D' && TEST_FILE.test(since[i + 1])) atBase.add(since[i + 1]);
  }
  const removed = new Set(out('diff', '--no-renames', '--name-only', '--diff-filter=D', '-z', base, 'HEAD').split('\0'));
  const missing = new Set([...atBase].filter((x) => !removed.has(x) && !existsSync(join(top, x))));
  // A sparse checkout leaves files off the disk on purpose ('S'); asked only when something is off the disk.
  if (missing.size) for (const x of out('ls-files', '-t', '-z').split('\0')) if (x.startsWith('S ')) missing.delete(x.slice(2));
  let gone = [...atBase].filter((x) => removed.has(x) || missing.has(x));
  // In a merge of main that is not committed yet, what main itself removed or renamed is not ours.
  if (gone.length && git('rev-parse', '-q', '--verify', 'MERGE_HEAD').status === 0 && git('merge-base', '--is-ancestor', 'MERGE_HEAD', MAIN).status === 0) {
    const theirs = new Set(tests('MERGE_HEAD'));
    gone = gone.filter((x) => theirs.has(x));
  }
  return gone;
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

/** The edit's test file and its standing, or null when the test rule does not apply to this call. */
function testTarget(toolName, toolInput, ctx) {
  if (!ctx.seen) return lookAtTest(toolName, toolInput, ctx);
  if (!ctx.seen.has(toolInput)) ctx.seen.set(toolInput, lookAtTest(toolName, toolInput, ctx));
  return ctx.seen.get(toolInput);
}

function lookAtTest(toolName, toolInput, ctx) {
  const cfg = ctx.config ?? DEFAULT_CONFIG;
  if (!cfg.testEditDeny || !EDIT_TOOLS.has(String(toolName ?? ''))) return null;
  const raw = String(toolInput.file_path ?? toolInput.notebook_path ?? '');
  if (!raw) return null;
  const fullDir = String(ctx.projectDir ?? ctx.cwd ?? '');
  const path = resolve(String(ctx.cwd ?? (fullDir || '.')), raw);
  const file = norm(raw);
  const real = realTarget(path).full;
  if (!TEST_FILE.test(file) && !TEST_FILE.test(real)) return null;
  if (!inProject(fullDir, cfg)) return null;
  const allow = String(ctx.allowTestEdits ?? process.env[cfg.testEditAllowEnv] ?? '').split(',').map((x) => norm(x.trim()).toLowerCase()).filter(Boolean);
  const low = file.toLowerCase();
  if (allow.some((a) => low === a || low.endsWith('/' + a))) return null;
  const known = ctx.isOnMain ?? ctx.isTracked; // injected by tests
  const standing = known ? { state: known(file, fullDir) ? 'main' : 'free', full: real } : testStanding(path);
  let gone = [];
  if (!known && standing.state === 'free') {
    const listed = (x) => allow.some((a) => x === a || x.endsWith('/' + a) || a.endsWith('/' + x));
    // Outside any repository there is nothing to have been moved.
    try { if (standing.repo) gone = goneTests(standing.repo).filter((x) => !listed(x.toLowerCase())); } catch { standing.state = 'stop'; }
  }
  return { cfg, path, standing, gone };
}

/** Reason when the edit targets a test that is on origin/main (or cannot be told apart from one), otherwise null. */
export function testEditBlock(toolName, toolInput = {}, ctx = {}) {
  const t = testTarget(toolName, toolInput, ctx);
  if (!t || (t.standing.state === 'free' && !t.gone.length)) return null; // a new test file is fine
  const ask = `ask ${t.cfg.escalateTo} to list this file in the ticket (${t.cfg.testEditAllowEnv}).`;
  if (t.standing.state === 'stop') return `cannot tell whether this test is on ${MAIN} (the ref or the repository is unreadable), so it counts as existing. Fetch origin, or ${ask}`;
  if (t.gone.length) return `a test the branch had at its merge base with ${MAIN} is gone (moved or deleted): ${t.gone.slice(0, 5).join(', ')}${t.gone.length > 5 ? ` and ${t.gone.length - 5} more` : ''}. A moved test stays locked, so no test file may be edited. Put it back, or ${ask}`;
  return `editing an existing test file is not allowed unless the ticket lists it as changeable: it is on ${MAIN}, or is a renamed or copied test from there. Add a NEW test file, or ${ask}`;
}

/** Text to show when a test that is new (not on origin/main) is being corrected, otherwise null. Never blocks. */
export function testEditNote(toolName, toolInput = {}, ctx = {}) {
  const t = testTarget(toolName, toolInput, ctx);
  if (!t || t.standing.state !== 'free' || t.gone.length || !existsSync(t.path)) return null;
  return `new test corrected, name it in the report: ${norm(t.standing.full)} (if this edit is granted). Never ask less than before; give the old and the new line.`;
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
  const c = cmd.replace(/\s+/g, ' ');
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
  if (git(String.raw`branch\b[^;&|]*(?:\s-[a-zA-Z]*D[a-zA-Z]*\b|--delete\s+--force|--force\s+--delete)`)) return `git branch -D force-deletes a branch. Send ${cfg.escalateTo} a candidate list instead.`;
  if (git(String.raw`checkout\b[^;&|]*(?:\s-f\b|--force\b|\s--\s+\.|\s\.(?:\s|$))`) || git(String.raw`restore\b[^;&|]*(?:\s\.(?:\s|$)|--source\b[^;&|]*\s\.(?:\s|$))`)) return 'checkout -f / checkout . / restore . discard working-tree changes.';
  if (git(String.raw`switch\b[^;&|]*(?:\s-f\b|--force\b|--discard-changes\b)`)) return 'git switch -f / --discard-changes discards working-tree changes.';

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
  const ctx = { cwd: ev.cwd, projectDir: process.env.CLAUDE_PROJECT_DIR, config, seen: new Map() };
  let reason = null;
  try { reason = check(ev.tool_name, ev.tool_input, ctx); } catch { process.exit(0); }
  if (reason) {
    process.stderr.write(`BLOCKED by project guardrail: ${reason} If this is really needed, ask ${config.escalateTo}.\n`);
    process.exit(2);
  }
  let note = null;
  try { note = testEditNote(ev.tool_name, ev.tool_input, ctx); } catch { process.exit(0); }
  // No permissionDecision: the normal permission flow still applies.
  if (note) process.stdout.write(JSON.stringify({ systemMessage: note, hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: note } }), () => process.exit(0));
  else process.exit(0);
}

if (process.argv[1] && /guardrails\.mjs$/.test(process.argv[1].replace(/\\/g, '/'))) main();
