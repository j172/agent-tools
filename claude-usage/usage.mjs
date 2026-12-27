#!/usr/bin/env node
// Shows AI plan usage: the Claude numbers that statusline.mjs saved, and the Antigravity quota from `agy usage --json` (live, read-only).
// Usage : node usage.mjs [--json] [--no-claude] [--no-agy] [--config FILE]
// Settings: --config FILE, else CLAUDE_USAGE_CONFIG, else ~/.claude/claude-usage.config.json (see config.example.json).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { STATUS_FILE } from './statusline.mjs';

export const STALE_MINUTES = 120;

/** The file named by --config or CLAUDE_USAGE_CONFIG must exist; the default one may be absent. */
export function loadSettings(file, env = process.env) {
  const named = file || env.CLAUDE_USAGE_CONFIG;
  const p = named || path.join(os.homedir(), '.claude', 'claude-usage.config.json');
  if (!named && !fs.existsSync(p)) return {};
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

/** "2026-01-31 14:05:00 UTC": in `timeZone` (left out: the PC's own) with `timeLabel` after it. */
export const formatTime = (ms, { timeZone, timeLabel } = {}) =>
  [new Date(ms).toLocaleString('sv-SE', timeZone ? { timeZone } : {}), timeLabel ?? timeZone].filter(Boolean).join(' ');

export function claudeStatus(file = STATUS_FILE, settings = {}, now = Date.now()) {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return { error: `no ${file} yet: set statusline.mjs as the status line, then wait for the next Claude Code reply` };
  }
  const at = Date.parse(data.observed_at);
  // resets_at is documented as Unix seconds
  const view = (w) => (w ? { usedPercent: Math.round(w.used_percentage * 10) / 10, resetsAt: w.resets_at ? formatTime(w.resets_at * 1000, settings) : null } : null);
  const ageMinutes = Math.round((now - at) / 60000);
  return { file, observedAt: formatTime(at, settings), ageMinutes, stale: ageMinutes > STALE_MINUTES, model: data.model, fiveHour: view(data.rate_limits?.five_hour), weekly: view(data.rate_limits?.seven_day) };
}

/** The text of `agy usage --json` -> { pool: [{ window, remainingPercent, resetsAt }] }. */
export function parseAgy(raw, settings = {}) {
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return { error: 'agy usage returned non-JSON' };
  }
  const groups = data?.command?.data?.groups;
  if (!Array.isArray(groups)) return { error: 'agy usage JSON has no groups', text: data?.response };
  // a reset time in 1970 means the window has not started
  const reset = (t) => (t && !t.startsWith('1970') ? formatTime(Date.parse(t), settings) : 'not started');
  return Object.fromEntries(groups.map((g) => [g.name, (g.buckets || []).map((b) => ({ window: b.window, remainingPercent: Math.round(b.remaining_fraction * 1000) / 10, resetsAt: reset(b.reset_time) }))]));
}

function agyUsage(settings) {
  const installed = process.platform === 'win32' ? path.join(process.env.LOCALAPPDATA || '', 'agy', 'bin', 'agy.exe') : '';
  try {
    return parseAgy(execFileSync(installed && fs.existsSync(installed) ? installed : 'agy', ['usage', '--json'], { encoding: 'utf8', timeout: 60000, windowsHide: true }), settings);
  } catch (e) {
    return { error: `agy usage failed: ${String(e.message || e).split('\n')[0]}` };
  }
}

export function render({ queriedAt, claudeCodeStatusLine: s, antigravity: a }) {
  const out = [`Queried ${queriedAt}`];
  if (s?.error) out.push(`Claude Code status line: ${s.error}`);
  else if (s) {
    out.push(`Claude plan usage (Claude Code status line, observed ${s.observedAt}, ${s.ageMinutes} min old):`);
    if (s.fiveHour) out.push(`  5-hour         ${s.fiveHour.usedPercent}% used, resets ${s.fiveHour.resetsAt}`);
    if (s.weekly) out.push(`  weekly         ${s.weekly.usedPercent}% used, resets ${s.weekly.resetsAt}`);
    if (s.stale) out.push('  WARNING: older than 2 h (no Claude Code reply since): the % may have moved.');
  }
  if (a?.error) out.push(`Antigravity: ${a.error}`);
  else if (a) {
    out.push('Antigravity quota (live from `agy usage`):');
    for (const [pool, buckets] of Object.entries(a)) for (const b of buckets) out.push(`  ${pool.padEnd(22)} ${b.window.padEnd(7)} ${String(b.remainingPercent).padStart(5)}% remaining, resets ${b.resetsAt}`);
  }
  return out.join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const ci = args.indexOf('--config');
  const settings = loadSettings(ci >= 0 ? args[ci + 1] : '');
  const result = { queriedAt: formatTime(Date.now(), settings) };
  if (!args.includes('--no-claude')) result.claudeCodeStatusLine = claudeStatus(STATUS_FILE, settings);
  if (!args.includes('--no-agy')) result.antigravity = agyUsage(settings);
  console.log(args.includes('--json') ? JSON.stringify(result, null, 2) : render(result));
}
