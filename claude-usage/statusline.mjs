#!/usr/bin/env node
// Claude Code status-line command. Claude Code pipes session data as JSON to stdin; on claude.ai subscriptions it has
// rate_limits.five_hour and rate_limits.seven_day, each with used_percentage (0-100) and resets_at (Unix seconds), and either may be absent.
// Fields: https://code.claude.com/docs/en/statusline
// Keeps only those numbers, the model name and the time in ~/.claude/usage-status.json (read by usage.mjs) and prints one short line.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const STATUS_FILE = path.join(os.homedir(), '.claude', 'usage-status.json');

const readWindow = (w) => (w && Number.isFinite(w.used_percentage) ? { used_percentage: w.used_percentage, resets_at: w.resets_at ?? null } : null);

/** null when the input has no usage numbers: the last known ones are then left in place. */
export function record(input, now = new Date()) {
  let data;
  try {
    data = JSON.parse(input);
  } catch {
    // not JSON: nothing to record
    return null;
  }
  const five_hour = readWindow(data?.rate_limits?.five_hour);
  const seven_day = readWindow(data?.rate_limits?.seven_day);
  if (!five_hour && !seven_day) return null;
  return { observed_at: now.toISOString(), rate_limits: { five_hour, seven_day }, model: data.model?.display_name || data.model?.id || null };
}

export function line(r) {
  const { five_hour, seven_day } = r?.rate_limits ?? {};
  return [five_hour && `5h ${Math.round(five_hour.used_percentage)}%`, seven_day && `wk ${Math.round(seven_day.used_percentage)}%`].filter(Boolean).join(' | ');
}

/** Written whole, then renamed into place, so a reader never sees half a file. A failed write is skipped: the next reply writes again. */
export function save(r, file = STATUS_FILE) {
  const temp = `${file}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(temp, JSON.stringify(r));
    fs.renameSync(temp, file);
    return true;
  } catch {
    fs.rmSync(temp, { force: true });
    return false;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  let input = '';
  try {
    input = fs.readFileSync(0, 'utf8');
  } catch {
    // no stdin
  }
  const r = record(input);
  if (r) save(r);
  console.log(line(r));
}
