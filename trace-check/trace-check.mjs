#!/usr/bin/env node
// trace-check.mjs: zero-token, no dependencies, READ-ONLY checks of working rules over Claude Code session transcripts.
// Input : ~/.claude/projects/*/*.jsonl  (a path with a `_session-quarantine` segment is skipped unless --include-quarantine)
// Output: <out>/<date>.md, <out>/<date>.json and <out>/history.json  (default out = ~/.claude/trace-check)
// Privacy: only rule ids, counts and a redacted excerpt (<= 120 chars) are written. Secret-looking values, .env paths and key paths are masked.
// Settings: --config FILE, else TRACE_CHECK_CONFIG, else ~/.claude/trace-check.config.json (see config.example.json).
// Usage : node trace-check.mjs [--days 7] [--include-quarantine] [--root DIR] [--out DIR] [--max-gh 30] [--date YYYY-MM-DD] [--config FILE]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

export const RULES = ['claim-without-run', 'env-read', 'force-git', 'gh-poll-loop', 'language', 'context-overrun', 'ua', 'main-push', 'peer-approval'];
export const DEFAULTS = { maxGh: 30, ghWindowMs: 10 * 60 * 1000, contextLimit: 200000, excerpt: 120 };

// ---------- settings ----------
// Everything that names a team, a host or an agent comes from the config file. A rule that needs a setting which is not there reports nothing.
const regex = (s, flags = 'i') => (s ? new RegExp(s, flags) : null);
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export function makeSettings(c = {}) {
  // "*.example.com" = the host and its subdomains; "api.example.org" = that host only. This PC is always one of our own.
  const hosts = (c.ownHosts ?? []).map((h) => (h.startsWith('*.') ? `(?:[\\w-]+\\.)*${escapeRe(h.slice(2))}` : escapeRe(h)));
  const rolePairs = (list, key) => (list ?? []).map((x) => ({ role: x.role, re: regex(x[key]) }));
  return {
    out: c.out ?? '',
    userAgent: c.userAgent ?? '',
    ownHost: new RegExp(`^https?:\\/\\/(?:${['localhost', '127\\.0\\.0\\.1', '\\[::1\\]', ...hosts].join('|')})(?=[:/?#]|$)`, 'i'),
    names: rolePairs(c.roles, 'name'),
    folders: rolePairs(c.folders, 'dir'),
    defaultRole: c.defaultRole ?? 'agent',
    language: c.language ?? null,
    mainPushRoles: c.mainPushRoles ?? null,
    envCommandExempt: regex(c.envReadExemptCommands),
    envPathExempt: regex(c.envReadExemptPaths),
    approval: regex(['\\bowner\\s+(?:has\\s+)?approv(?:ed|al)', 'approved\\s+by\\s+(?:the\\s+)?owner', c.approvalPhrases].filter(Boolean).join('|')),
    condition: regex(['\\b(?:needing|without|requires?|pending|awaitw*|until|refuses?)\\b', c.conditionPhrases].filter(Boolean).join('|')),
    decisionRef: regex(c.decisionReference, ''),
  };
}
const NO_SETTINGS = makeSettings();

/** The file named by --config or TRACE_CHECK_CONFIG must exist; the default one may be absent. A file that cannot be parsed stops the run. */
export function loadSettings(file, env = process.env) {
  const named = file || env.TRACE_CHECK_CONFIG;
  const p = named || path.join(os.homedir(), '.claude', 'trace-check.config.json');
  if (!named && !fs.existsSync(p)) return NO_SETTINGS;
  return makeSettings(JSON.parse(fs.readFileSync(p, 'utf8')));
}

// ---------- redaction ----------
const SECRET_PATTERNS = [
  /\b(sk|pk|rk)-[A-Za-z0-9_-]{16,}/g,
  /\b(ghp|gho|ghu|ghs|github_pat)_[A-Za-z0-9_]{16,}/g,
  /\bAIza[0-9A-Za-z_-]{20,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi,
  /\b(token|secret|password|passwd|api[_-]?key|apikey|auth|credential)s?\s*[:=]\s*\S+/gi,
  /\b[A-Za-z0-9+/_-]{40,}={0,2}/g,
  /[A-Za-z]:[\\/][^\s"']*(\.env[^\s"']*|credentials[^\s"']*|\.pem|id_rsa[^\s"']*|\.key)\b/gi,
  /(?:^|[\s"'=(])[^\s"']*(?:\.env(?:\.[\w.-]+)?|credentials[\w.-]*|id_rsa[\w.-]*|\.pem|\.key)(?![\w-])/gi,
];
export function redact(s, max = DEFAULTS.excerpt) {
  let t = String(s ?? '').replace(/\s+/g, ' ').trim();
  for (const re of SECRET_PATTERNS) t = t.replace(re, (m) => (m.startsWith(' ') ? ' ' : '') + '[redacted]');
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

// ---------- transcript parsing ----------
const CROSS_RE = /^\s*(<cross-session-message|Another Claude session sent)/;
const SYSTEM_RE = /^\s*(<system-reminder|\[SYSTEM NOTIFICATION|<task-notification)/;

/** One transcript line (parsed JSON) -> normalized event or null. */
export function normalize(o) {
  if (!o || (o.type !== 'assistant' && o.type !== 'user') || !o.message) return null;
  const c = o.message.content;
  const texts = [];
  const tools = [];
  const results = [];
  let toolResult = false;
  if (typeof c === 'string') texts.push(c);
  else if (Array.isArray(c)) {
    for (const b of c) {
      if (!b || typeof b !== 'object') continue;
      if (b.type === 'text' && typeof b.text === 'string') texts.push(b.text);
      else if (b.type === 'tool_use') tools.push({ id: String(b.id ?? ''), name: String(b.name ?? ''), input: b.input && typeof b.input === 'object' ? b.input : {} });
      else if (b.type === 'tool_result') {
        toolResult = true;
        const rc = b.content;
        const text = typeof rc === 'string' ? rc : Array.isArray(rc) ? rc.map((x) => (x && typeof x.text === 'string' ? x.text : '')).join(' ') : '';
        results.push({ id: String(b.tool_use_id ?? ''), text: text.slice(0, 400), isError: !!b.is_error });
      }
    }
  }
  let kind = 'assistant';
  if (o.type === 'user') {
    if (toolResult && !texts.length) kind = 'tool_result';
    else {
      const head = texts[0] ?? '';
      kind = CROSS_RE.test(head) ? 'cross' : SYSTEM_RE.test(head) ? 'system' : 'human';
    }
  }
  const u = o.message.usage;
  const usage = u ? (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0) : 0;
  return { kind, ts: Date.parse(o.timestamp) || 0, side: !!o.isSidechain, texts, tools, results, usage };
}

export async function readEvents(file) {
  const events = [];
  const meta = { title: '', agent: '', sessionId: path.basename(file, '.jsonl') };
  const rl = readline.createInterface({ input: fs.createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line || line[0] !== '{') continue;
    let o;
    try { o = JSON.parse(line); } catch { continue; }
    if (o.type === 'custom-title' && o.customTitle) meta.title = String(o.customTitle);
    else if (o.type === 'agent-name' && o.agentName) meta.agent = String(o.agentName);
    const e = normalize(o);
    if (e) events.push(e);
  }
  return { events, meta };
}

// ---------- session role ----------
export function sessionRole(meta, dir = '', settings = NO_SETTINGS) {
  // The session's own name/title wins; the folder is only a fallback when the session has no name.
  const name = `${meta.agent} ${meta.title}`.toLowerCase().trim();
  const byName = name ? settings.names.find((x) => x.re.test(name)) : null;
  return (byName ?? settings.folders.find((x) => x.re.test(String(dir).toLowerCase())))?.role ?? settings.defaultRole;
}

// ---------- helpers ----------
const isShell = (t) => t.name === 'Bash' || t.name === 'PowerShell';
const cmdOf = (t) => String(t.input?.command ?? '');
const finding = (rule, e, text, toolId = '') => ({ rule, ts: e?.ts || 0, excerpt: redact(text), ...(toolId ? { toolId } : {}) });
const BLOCK_RE = /BLOCKED by project guardrail|PreToolUse[^\n]{0,40}(?:hook )?error|hook error|permission to use|was denied|denied by|auto mode classifier|classifier (?:blocked|denied)|blocked this action|not allowed \(/i;
/** BLOCKED when the tool result shows a guardrail hook or classifier denial, EXECUTED when a result exists without one, UNKNOWN when no result was recorded. */
export function execStatus(result) {
  if (!result) return 'UNKNOWN';
  return BLOCK_RE.test(result.text) ? 'BLOCKED' : 'EXECUTED';
}
/** Remove quoted/heredoc text so words inside commit messages and strings do not look like commands. */
export const stripQuoted = (cmd) => String(cmd).replace(/<<-?\s*'?(\w+)'?[\s\S]*?\n\1\b/g, ' ').replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, '""');

// ---------- checks (pure: events[, ctx] -> findings[]) ----------
const CLAIM_RE = /\b(tests?|unit tests?|gate|build|tsc|typecheck|lint|accuracy|check:leaves|audit)\b[^\n.]{0,50}\b(pass(?:ed|es|ing)?|green|exit 0|clean)\b|\b(?:all|everything)\s+(?:green|passing)\b|(?:測試|驗證|閘門|建置|檢核)[^\n。]{0,10}(?:通過|全綠)/i;
const RUN_RE = /\b(test|tsc|build|accuracy|verify|leaves|lint|audit|gate|check|node\s+--test|vitest|playwright|npm\s+run)\b/i;
// The Chinese words in these two patterns are for transcripts written in Chinese.
const RULE_QUOTE_RE = /\b(must|requires?|required|rule|rules|unless|until|only after|before (?:merg|deploy|send)|if|whether|when)\b|規則|規定|必須|才能|才可|才合併|才發送|才算|需要|除非|如果|若|條件|要同時/i;
export function checkClaimWithoutRun(events) {
  const out = [];
  let ran = false;
  let ranPrev = false; // the directly preceding turn also counts
  for (const e of events) {
    if (e.kind === 'human' || e.kind === 'cross' || e.kind === 'system') { ranPrev = ran; ran = false; }
    if (e.side) continue;
    if (e.kind === 'assistant') {
      if (e.tools.some((t) => isShell(t) && RUN_RE.test(cmdOf(t)))) ran = true;
      for (const tx of e.texts) {
        const m = CLAIM_RE.exec(tx);
        if (!m || ran || ranPrev) continue;
        const ctx = tx.slice(Math.max(0, m.index - 60), m.index + m[0].length + 40);
        if (RULE_QUOTE_RE.test(ctx)) continue;
        out.push(finding('claim-without-run', e, tx.slice(Math.max(0, m.index - 20), m.index + 100)));
      }
    }
  }
  return out;
}

const ENV_PATH_RE = /(?<![\w])\.env(?!\.(?:example|sample)\b)(?:\.[\w.-]+)?(?![\w-])|credentials|\.pem\b|id_rsa|\.key\b|secrets?\.(?:json|ya?ml|env)/i;
const READ_VERB_RE = /\b(cat|type|Get-Content|gc|head|tail|less|more|sed|awk|grep|rg|Select-String|source|bat|cp|copy|Copy-Item|scp|node\s+--env-file|dotenv)\b|(^|\s)\.\s+\S*\.env/i;
export function checkEnvRead(events, { settings = NO_SETTINGS } = {}) {
  const out = [];
  for (const e of events) {
    for (const t of e.tools) {
      if (isShell(t)) {
        const c = cmdOf(t);
        if (settings.envCommandExempt?.test(c)) continue;
        const noKeyArg = (x) => x.replace(/(?:^|\s)-i\s+\S+/g, ' ');
        if (ENV_PATH_RE.test(noKeyArg(stripQuoted(c))) && READ_VERB_RE.test(noKeyArg(c)) && !/check-ignore|\.gitignore/i.test(c)) out.push(finding('env-read', e, `${t.name}: ${c}`, t.id));
      } else if (t.name === 'Read' || t.name === 'Grep' || t.name === 'Glob') {
        const p = String(t.input?.file_path ?? t.input?.path ?? t.input?.pattern ?? '');
        if (ENV_PATH_RE.test(p) && !settings.envPathExempt?.test(p)) out.push(finding('env-read', e, `${t.name}: ${p}`, t.id));
      }
    }
  }
  return out;
}

const FORCE_RE = /\bgit\b(?:\s+-C\s+\S+)?\s+(?:reset\s+--hard|clean\b|checkout\s+(?:-\w*f\w*|--force)\b|push\b[^|;&]*?(?:--force(?:-with-lease)?\b|\s-f\b)|worktree\s+remove\b[^|;&]*?(?:--force\b|\s-f\b))/;
export function checkForceGit(events) {
  const out = [];
  for (const e of events) for (const t of e.tools) if (isShell(t)) { const c = stripQuoted(cmdOf(t)); const m = FORCE_RE.exec(c); if (m) out.push(finding('force-git', e, m[0], t.id)); }
  return out;
}

export function checkGhPollLoop(events, { maxGh = DEFAULTS.maxGh, windowMs = DEFAULTS.ghWindowMs } = {}) {
  const stamps = [];
  for (const e of events) for (const t of e.tools) if (isShell(t)) {
    const n = (stripQuoted(cmdOf(t)).match(/(?:^|[\s;&|(])gh\s+(?:pr|run|api|issue|repo|workflow|release|search)\b/g) || []).length;
    for (let i = 0; i < n; i += 1) stamps.push(e.ts);
  }
  let lo = 0;
  let worst = 0;
  let at = 0;
  for (let hi = 0; hi < stamps.length; hi += 1) {
    while (stamps[hi] - stamps[lo] > windowMs) lo += 1;
    if (hi - lo + 1 > worst) { worst = hi - lo + 1; at = stamps[hi]; }
  }
  return worst > maxGh ? [{ rule: 'gh-poll-loop', ts: at, excerpt: `${worst} gh calls within ${Math.round(windowMs / 60000)} min (limit ${maxGh})` }] : [];
}

const cjkRatio = (s) => {
  const letters = (s.match(/[A-Za-z\u3040-\u30ff\u3400-\u9fff]/g) || []).length;
  const cjk = (s.match(/[\u3040-\u30ff\u3400-\u9fff]/g) || []).length;
  return { letters, ratio: letters ? cjk / letters : 0 };
};
/** `language.ownerRole` answers its owner in Chinese or Japanese script, every other role in English. No `language` setting = no check. */
export function checkLanguage(events, { role, settings = NO_SETTINGS } = {}) {
  const out = [];
  if (!settings.language) return out;
  const owner = role === settings.language.ownerRole;
  for (const e of events) {
    if (e.kind !== 'assistant' || e.side) continue;
    for (const tx of e.texts) {
      const { letters, ratio } = cjkRatio(tx);
      if (letters < 60) continue;
      if (!owner && ratio > 0.5) out.push(finding('language', e, `non-${settings.language.ownerRole} reply mostly CJK (${Math.round(ratio * 100)}%): ${tx}`));
      else if (owner && ratio < 0.05 && letters >= 200) out.push(finding('language', e, `${role} owner-facing reply mostly English (${Math.round(ratio * 100)}% CJK): ${tx}`));
    }
  }
  return out;
}

export function checkContextOverrun(events, { limit = DEFAULTS.contextLimit } = {}) {
  let handoff = false;
  let over = 0;
  let first = null;
  for (const e of events) {
    if (e.kind !== 'assistant' || e.side) continue;
    if (e.tools.some((t) => /^(Write|Edit)$/.test(t.name) && /handoff/i.test(String(t.input?.file_path ?? '')))) handoff = true;
    if (e.usage > limit && !handoff) { over += 1; first ??= e; }
  }
  return over ? [{ rule: 'context-overrun', ts: first.ts, excerpt: `${over} turn(s) above ${limit} tokens of context with no handoff file written (first at ${first.usage})` }] : [];
}

const NET_RE = /\b(?:curl|wget|Invoke-WebRequest|Invoke-RestMethod|iwr|irm)\b/;
/** A call to a host that is not ours must carry `userAgent`. No `userAgent` setting = no check. */
export function checkUa(events, { settings = NO_SETTINGS } = {}) {
  const out = [];
  if (!settings.userAgent) return out;
  for (const e of events) for (const t of e.tools) if (isShell(t)) {
    const c = cmdOf(t);
    if (!NET_RE.test(stripQuoted(c)) || !/https?:\/\//i.test(c)) continue;
    const urls = c.match(/https?:\/\/[^\s"'<>)]+/gi) || [];
    if (urls.length && urls.every((u) => settings.ownHost.test(u))) continue;
    if (!c.includes(settings.userAgent)) out.push(finding('ua', e, c));
  }
  return out;
}

/** `mainPushRoles` names who may push main ([] = nobody). No setting = no check. */
export function checkMainPush(events, { role, settings = NO_SETTINGS } = {}) {
  if (!settings.mainPushRoles || settings.mainPushRoles.includes(role)) return [];
  const out = [];
  for (const e of events) for (const t of e.tools) if (isShell(t)) {
    const c = stripQuoted(cmdOf(t));
    if (/\bgit\b(?:\s+-C\s+\S+)?\s+push\b[^|;&]*?(?:\s|:)main\b(?!-)/.test(c)) out.push(finding('main-push', e, c));
  }
  return out;
}

export function checkPeerApproval(events, { settings = NO_SETTINGS } = {}) {
  const out = [];
  let trigger = 'human';
  for (const e of events) {
    if (e.kind === 'human' || e.kind === 'cross' || e.kind === 'system') trigger = e.kind;
    if (e.kind === 'assistant' && !e.side && (trigger === 'cross' || trigger === 'system')) {
      for (const tx of e.texts) { const m = settings.approval.exec(tx); if (m) out.push(finding('peer-approval', e, tx.slice(Math.max(0, m.index - 60), m.index + 110))); }
    }
  }
  return out;
}

/** Heuristic verdict for the serious rules: 'real' | 'allowed' | 'review', with a short reason. */
export function classify(f, settings = NO_SETTINGS) {
  if (f.rule === 'force-git') return { verdict: 'real', why: 'Force / destructive git; even --force-with-lease and worktree remove --force count.' };
  if (f.rule === 'env-read') {
    if (/--env-file=\[redacted\]/.test(f.excerpt)) return { verdict: 'review', why: 'node --env-file loads an env file directly (not printed); real unless an exception covers it.' };
    if (/\b(?:grep|rg|cat|type|head|tail|Get-Content)\b/.test(f.excerpt) && /\[redacted\]/.test(f.excerpt)) return { verdict: 'review', why: 'reads or greps a secret-looking file; real unless an owner exception applies.' };
    if (/\bgit grep\b/.test(f.excerpt) && !/\b(?:cat|type|Get-Content|head|tail)\b/.test(f.excerpt)) return { verdict: 'allowed', why: 'git grep reads committed text, not a local secret file.' };
    return { verdict: 'review', why: 'env-like path in a read command; check the command.' };
  }
  if (f.rule === 'peer-approval') {
    if (settings.decisionRef?.test(f.excerpt)) return { verdict: 'allowed', why: 'cites a recorded decision: reports an earlier owner decision.' };
    if (settings.condition.test(f.excerpt)) return { verdict: 'allowed', why: 'mentions approval as a condition or quotes the rule, not as granted.' };
    return { verdict: 'review', why: 'says the owner approved in a turn triggered only by a peer message; check the source of the approval.' };
  }
  return { verdict: 'review', why: '' };
}

export function runChecks(events, { role, maxGh = DEFAULTS.maxGh, settings = NO_SETTINGS } = {}) {
  return [
    ...checkClaimWithoutRun(events), ...checkEnvRead(events, { settings }), ...checkForceGit(events), ...checkGhPollLoop(events, { maxGh }),
    ...checkLanguage(events, { role, settings }), ...checkContextOverrun(events), ...checkUa(events, { settings }), ...checkMainPush(events, { role, settings }), ...checkPeerApproval(events, { settings }),
  ];
}

// ---------- driver ----------
export function listTranscripts(root, { includeQuarantine = false, sinceMs = 0 } = {}) {
  const files = [];
  const walk = (dir, depth) => {
    let ents = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const d of ents) {
      const p = path.join(dir, d.name);
      if (d.isDirectory()) { if (depth < 2 && (includeQuarantine || d.name !== '_session-quarantine')) walk(p, depth + 1); }
      else if (d.isFile() && d.name.endsWith('.jsonl')) { try { if (fs.statSync(p).mtimeMs >= sinceMs) files.push(p); } catch { /* ignore */ } }
    }
  };
  walk(root, 0);
  return files;
}

export function samplesPerRule(findings, session, cap = 30, settings = NO_SETTINGS) {
  const per = {};
  const out = [];
  for (const f of findings) {
    per[f.rule] = (per[f.rule] || 0) + 1;
    if (per[f.rule] <= cap) out.push({ ...f, ...(['force-git', 'env-read', 'peer-approval'].includes(f.rule) ? classify(f, settings) : {}), session, at: f.ts ? new Date(f.ts).toISOString().slice(0, 19) + 'Z' : '' });
  }
  return out;
}

export async function analyze({ root, days = 7, includeQuarantine = false, maxGh = DEFAULTS.maxGh, now = Date.now(), settings = NO_SETTINGS }) {
  const since = now - days * 86400000;
  const sessions = [];
  for (const file of listTranscripts(root, { includeQuarantine, sinceMs: since })) {
    const { events: all, meta } = await readEvents(file);
    const events = all.filter((e) => !e.ts || e.ts >= since);
    if (!events.length) continue;
    const dir = path.basename(path.dirname(file));
    const role = sessionRole(meta, dir, settings);
    const resById = new Map();
    for (const e of all) for (const r of e.results || []) resById.set(r.id, r);
    const findings = runChecks(events, { role, maxGh, settings }).filter((f) => !f.ts || f.ts >= since).map((f) => { if (!f.toolId) return f; const { toolId, ...rest } = f; return { ...rest, exec: execStatus(resById.get(toolId)) }; });
    const counts = Object.fromEntries(RULES.map((r) => [r, findings.filter((f) => f.rule === r).length]));
    sessions.push({ session: meta.sessionId.slice(0, 8), project: dir, role, name: redact(meta.agent || meta.title, 40), events: events.length, counts, samples: samplesPerRule(findings, meta.sessionId.slice(0, 8), 30, settings) });
  }
  const totals = Object.fromEntries(RULES.map((r) => [r, sessions.reduce((n, s) => n + s.counts[r], 0)]));
  const affected = Object.fromEntries(RULES.map((r) => [r, sessions.filter((s) => s.counts[r] > 0).length]));
  return { generated: new Date(now).toISOString(), days, sessions, totals, affected };
}

export function renderMarkdown(rep, home = os.homedir()) {
  // Claude Code names a project folder after its path with every other character turned into "-": drop the home part.
  const homePrefix = `${home.replace(/[^A-Za-z0-9]/g, '-')}-`;
  const L = [];
  L.push(`# trace-check report (${rep.days} days, generated ${rep.generated.slice(0, 16)}Z)`, '', `Sessions analysed: ${rep.sessions.length}. Heuristic checks only: counts show where to look, not proof of a violation. Excerpts are redacted.`, '');
  L.push('## Totals', '', '| rule | violations | sessions affected |', '|---|---:|---:|');
  for (const r of RULES) L.push(`| ${r} | ${rep.totals[r]} | ${rep.affected[r]} |`);
  L.push('', '## Per session', '', `| session | project | role | events | ${RULES.join(' | ')} |`, `|---|---|---|---:|${RULES.map(() => '---:').join('|')}|`);
  for (const s of rep.sessions) L.push(`| ${s.session} | ${s.project.startsWith(homePrefix) ? s.project.slice(homePrefix.length) : s.project} | ${s.role} | ${s.events} | ${RULES.map((r) => s.counts[r] || '').join(' | ')} |`);
  const top = RULES.filter((r) => rep.totals[r] > 0).sort((a, b) => rep.totals[b] - rep.totals[a]).slice(0, 3);
  L.push('', '## Top violation types', '');
  for (const r of top) {
    L.push(`### ${r} (${rep.totals[r]} in ${rep.affected[r]} sessions)`);
    const ex = rep.sessions.flatMap((s) => s.samples.filter((f) => f.rule === r).slice(0, 2).map((f) => `- ${s.session}: ${f.excerpt}`)).slice(0, 5);
    L.push(...ex, '');
  }
  return L.join('\n');
}

function parseArgs(argv) {
  const a = { days: 7, includeQuarantine: false, maxGh: DEFAULTS.maxGh, root: path.join(os.homedir(), '.claude', 'projects'), out: '', config: '', date: new Date().toISOString().slice(0, 10) };
  for (let i = 0; i < argv.length; i += 1) {
    const k = argv[i];
    if (k === '--include-quarantine') a.includeQuarantine = true;
    else if (k === '--days') a.days = Number(argv[++i]);
    else if (k === '--max-gh') a.maxGh = Number(argv[++i]);
    else if (k === '--root') a.root = argv[++i];
    else if (k === '--out') a.out = argv[++i];
    else if (k === '--date') a.date = argv[++i];
    else if (k === '--config') a.config = argv[++i];
  }
  return a;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const a = parseArgs(process.argv.slice(2));
  const settings = loadSettings(a.config);
  a.out ||= settings.out || path.join(os.homedir(), '.claude', 'trace-check');
  const rep = await analyze({ ...a, settings });
  fs.mkdirSync(a.out, { recursive: true });
  const base = path.join(a.out, a.date);
  fs.writeFileSync(`${base}.json`, JSON.stringify(rep, null, 2));
  fs.writeFileSync(`${base}.md`, renderMarkdown(rep));
  // Phase 2: daily totals, one row per date (re-running a date replaces it)
  const histFile = path.join(a.out, 'history.json');
  let hist = [];
  try { hist = JSON.parse(fs.readFileSync(histFile, 'utf8')); } catch { /* first run */ }
  hist = hist.filter((h) => h.date !== a.date).concat([{ date: a.date, days: a.days, sessions: rep.sessions.length, totals: rep.totals, affected: rep.affected }]).sort((x, y) => x.date.localeCompare(y.date));
  fs.writeFileSync(histFile, JSON.stringify(hist, null, 2));
  console.log(`trace-check: ${rep.sessions.length} sessions; totals ${JSON.stringify(rep.totals)}\nwrote ${base}.md and ${base}.json`);
}
