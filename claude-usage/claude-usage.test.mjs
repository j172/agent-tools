// Run: node --test claude-usage.test.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { line, record, save } from './statusline.mjs';
import { claudeStatus, formatTime, loadSettings, parseAgy, render } from './usage.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'claude-usage-'));
const AT = new Date('2026-01-31T12:00:00Z');
const RESET = Date.parse('2026-01-31T14:00:00Z') / 1000;
const input = JSON.stringify({ model: { display_name: 'Model X' }, cwd: '/private', rate_limits: { five_hour: { used_percentage: 23.45, resets_at: RESET }, seven_day: { used_percentage: 0, resets_at: RESET } } });
const settings = loadSettings(path.join(import.meta.dirname, 'config.example.json'));

test('record: keeps only the usage numbers, the model and the time', () => {
  assert.deepEqual(record(input, AT), { observed_at: AT.toISOString(), rate_limits: { five_hour: { used_percentage: 23.45, resets_at: RESET }, seven_day: { used_percentage: 0, resets_at: RESET } }, model: 'Model X' });
  assert.equal(line(record(input, AT)), '5h 23% | wk 0%');
});

test('record: no usage numbers or bad input records nothing; one window may be absent', () => {
  for (const bad of ['', 'x', '{}', '{"rate_limits":{}}', 'null']) assert.equal(record(bad), null, bad);
  const one = record('{"rate_limits":{"seven_day":{"used_percentage":41}}}', AT);
  assert.equal(one.rate_limits.five_hour, null);
  assert.deepEqual(one.rate_limits.seven_day, { used_percentage: 41, resets_at: null });
  assert.equal(line(one), 'wk 41%');
  assert.equal(line(null), '');
});

test('the status-line command writes the file that the reader reads', () => {
  const home = tmp();
  const out = execFileSync(process.execPath, [path.join(import.meta.dirname, 'statusline.mjs')], { input, encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home } });
  assert.equal(out.trim(), '5h 23% | wk 0%');
  const s = claudeStatus(path.join(home, '.claude', 'usage-status.json'), settings);
  assert.equal(s.weekly.usedPercent, 0);
  assert.equal(s.fiveHour.usedPercent, 23.5);
  assert.deepEqual(fs.readdirSync(path.join(home, '.claude')), ['usage-status.json']);
  fs.rmSync(home, { recursive: true, force: true });
});

test('claudeStatus: age, staleness after 2 hours, times in the set zone, a missing file is an error', () => {
  const dir = tmp();
  const file = path.join(dir, 's.json');
  assert.match(claudeStatus(file).error, /set statusline\.mjs/);
  save(record(input, AT), file);
  const fresh = claudeStatus(file, settings, AT.getTime() + 120 * 60000);
  assert.equal(fresh.stale, false);
  assert.equal(fresh.observedAt, '2026-01-31 13:00:00 CET');
  assert.equal(fresh.weekly.resetsAt, '2026-01-31 15:00:00 CET');
  assert.equal(claudeStatus(file, settings, AT.getTime() + 121 * 60000).stale, true);
  assert.equal(formatTime(AT.getTime(), { timeZone: 'UTC' }), '2026-01-31 12:00:00 UTC');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('parseAgy: pools and windows; a 1970 reset has not started; bad output is an error', () => {
  const raw = JSON.stringify({ command: { data: { groups: [{ name: 'Pool', buckets: [{ window: 'weekly', remaining_fraction: 0.8765, reset_time: '2026-01-31T14:00:00Z' }, { window: '5h', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' }] }] } } });
  assert.deepEqual(parseAgy(raw, settings), { Pool: [{ window: 'weekly', remainingPercent: 87.7, resetsAt: '2026-01-31 15:00:00 CET' }, { window: '5h', remainingPercent: 100, resetsAt: 'not started' }] });
  assert.match(parseAgy('x').error, /non-JSON/);
  assert.match(parseAgy('{}').error, /no groups/);
});

test('render: errors and warnings are printed', () => {
  const text = render({ queriedAt: 'now', claudeCodeStatusLine: { observedAt: 'then', ageMinutes: 200, stale: true, weekly: { usedPercent: 5, resetsAt: null } }, antigravity: { error: 'nope' } });
  assert.match(text, /weekly +5% used/);
  assert.match(text, /WARNING/);
  assert.match(text, /Antigravity: nope/);
});
