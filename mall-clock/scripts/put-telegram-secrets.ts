// Stores the two Telegram secrets of the Worker from a settings file, so that nobody has to open that file on screen.
//   node scripts/put-telegram-secrets.ts <settings file>
// Prints only "missing: <NAME>", "<NAME>: stored" or "<NAME>: NOT stored": never a value or a length, and nothing that wrangler or the file reader says.
// A name that the file does not have stops everything before wrangler is called.
// The file is parsed here and only the two values are used; they go to `wrangler secret put` through stdin, never on a command line.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';

export const NAMES = ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID'] as const;
const CONFIG = 'wrangler.local.jsonc';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export type Run = (args: string[], input?: string) => { status: number | null; stdout: string };

const wrangler: Run = (args, input = '') => {
  const r = spawnSync(process.execPath, [join(ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js'), ...args, '--config', CONFIG], { cwd: ROOT, input, encoding: 'utf8', timeout: 120000 });
  return { status: r.status, stdout: r.stdout ?? '' };
};

export function putSecrets(settings: string, run: Run = wrangler): { lines: string[]; ok: boolean } {
  const values = parseEnv(settings.replace(/^\uFEFF/, '')) as Record<string, string | undefined>;
  const missing = NAMES.filter((name) => !values[name]?.trim());
  if (missing.length) return { lines: missing.map((name) => `missing: ${name}`), ok: false };
  // The Worker must already exist: with piped input wrangler would otherwise make a new, empty one without asking.
  const reachable = run(['secret', 'list']).status === 0;
  const lines: string[] = [];
  let ok = true;
  for (const name of NAMES) {
    const value = values[name]!.trim();
    const stored = reachable && run(['secret', 'put', name], value).status === 0 && run(['secret', 'list']).stdout.includes(`"${name}"`);
    lines.push(`${name}: ${stored ? 'stored' : 'NOT stored'}`);
    ok &&= stored;
  }
  return { lines, ok };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let settings: string | null = null;
  try { settings = readFileSync(process.argv[2], 'utf8'); } catch { console.log('The settings file cannot be read: nothing stored.'); }
  const result = settings === null ? null : putSecrets(settings);
  for (const line of result?.lines ?? []) console.log(line);
  process.exitCode = result?.ok ? 0 : 1;
}
