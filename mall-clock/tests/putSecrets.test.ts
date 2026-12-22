// Made-up settings only: the script never prints a value, and hands each one to wrangler through stdin.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { putSecrets, type Run } from '../scripts/put-telegram-secrets.ts';

const settings = '\uFEFFDB_PASSWORD=made-up-db\nTELEGRAM_BOT_TOKEN="111:made-up-token"\r\nTELEGRAM_CHAT_ID=-100999\n';

function fake(answer: (args: string[]) => number = () => 0) {
  const calls: Array<{ args: string[]; input?: string }> = [];
  const stored: string[] = [];
  const run: Run = (args, input) => {
    calls.push({ args, input });
    const status = answer(args);
    if (args[1] === 'put' && status === 0) stored.push(args[2]);
    return { status, stdout: JSON.stringify(stored.map((name) => ({ name, type: 'secret_text' }))) };
  };
  return { run, calls };
}

test('both are stored; values go through stdin only and are not printed', () => {
  const { run, calls } = fake();
  const out = putSecrets(settings, run);
  assert.deepEqual(out, { ok: true, lines: ['TELEGRAM_BOT_TOKEN: stored', 'TELEGRAM_CHAT_ID: stored'] });
  assert.deepEqual(calls.filter((c) => c.args[1] === 'put').map((c) => c.input), ['111:made-up-token', '-100999']);
  assert.ok(!calls.some((c) => c.args.join(' ').includes('made-up')));
});

test('a Worker that cannot be listed gets nothing put', () => {
  const { run, calls } = fake(() => 1);
  assert.equal(putSecrets(settings, run).ok, false);
  assert.ok(!calls.some((c) => c.args[1] === 'put'));
});

test('a missing name or a failed put says NOT stored for that name only', () => {
  assert.deepEqual(putSecrets('TELEGRAM_CHAT_ID=1\n', fake().run).lines, ['TELEGRAM_BOT_TOKEN: NOT stored', 'TELEGRAM_CHAT_ID: stored']);
  const { run } = fake((args) => (args[2] === 'TELEGRAM_CHAT_ID' ? 1 : 0));
  assert.deepEqual(putSecrets(settings, run).lines, ['TELEGRAM_BOT_TOKEN: stored', 'TELEGRAM_CHAT_ID: NOT stored']);
});
