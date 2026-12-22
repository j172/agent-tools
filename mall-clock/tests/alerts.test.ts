// SA4 review: an alert never repeats every tick, is never lost silently, and the Worker's own problems are told once a day.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DISPATCH_URL, type Delivery, type Outages, runUptime } from '../src/core.ts';
import { sendTelegram, tick, type Env } from '../src/index.ts';

const at = (hhmm: string) => new Date(`2026-12-22T${hhmm}:00.000Z`);
const down = (async () => new Response('{"data":[{"id":1,"friendlyName":"site","status":"DOWN"}]}', { status: 200 })) as typeof fetch;

function harness(result: () => Delivery, saveFails = () => false) {
  let stored: Outages | null = null;
  const sent: string[] = [];
  const logs: string[] = [];
  const run = () =>
    runUptime(at('00:00'), {
      key: 'k',
      fetch: down,
      load: async () => stored,
      save: async (o) => {
        if (saveFails()) throw new Error('kv');
        stored = o;
      },
      notify: async (t) => (sent.push(t), result()),
      log: (l) => logs.push(l),
      sleep: async () => {},
    });
  return { run, sent, logs, stored: () => stored as Outages | null };
}

test('KV write failed: nothing is sent, and the next run sends it', async () => {
  let broken = true;
  const h = harness(() => true, () => broken);
  await h.run();
  assert.equal(h.sent.length, 0);
  assert.match(h.logs.join(), /state write failed/);
  broken = false;
  await h.run();
  await h.run();
  assert.equal(h.sent.length, 1);
});

test('Telegram clearly refused: the state is taken back and it is tried again', async () => {
  let answer: Delivery = false;
  const h = harness(() => answer);
  await h.run();
  assert.deepEqual(h.stored(), {});
  answer = true;
  await h.run();
  await h.run();
  assert.equal(h.sent.length, 2);
  assert.ok(h.stored()!['1']);
});

test('no answer from Telegram: counted as sent, and logged', async () => {
  const h = harness(() => 'unknown');
  await h.run();
  await h.run();
  assert.equal(h.sent.length, 1);
  assert.match(h.logs.join(), /counted as sent/);
});

test('sendTelegram: a 4xx or 5xx answer is a refusal, no answer is unknown', async () => {
  const env = { TELEGRAM_BOT_TOKEN: 'b', TELEGRAM_CHAT_ID: 'c' } as Env;
  assert.equal(await sendTelegram(env, 't', (async () => new Response('', { status: 429 })) as typeof fetch), false);
  assert.equal(await sendTelegram(env, 't', (async () => new Response('', { status: 502 })) as typeof fetch), false);
  assert.equal(await sendTelegram(env, 't', (async () => { throw new Error('timeout'); }) as typeof fetch), 'unknown');
});

test('a refused UptimeRobot key and a failed digest start each send one message a day', async () => {
  const kv = new Map<string, string>();
  const texts: string[] = [];
  const env: Env = {
    STATE: { get: async (k) => (kv.has(k) ? JSON.parse(kv.get(k)!) : null), put: async (k, v) => void kv.set(k, v) },
    GITHUB_DISPATCH_TOKEN: 'g', TELEGRAM_BOT_TOKEN: 'b', TELEGRAM_CHAT_ID: 'c', UPTIMEROBOT_API_KEY: 'u',
  };
  const fake = (async (url: string, init: RequestInit) => {
    if (url === DISPATCH_URL) return new Response('', { status: 401 });
    if (url.includes('api.telegram.org')) return texts.push(JSON.parse(String(init.body)).text), new Response('{}', { status: 200 });
    return new Response('', { status: 401 });
  }) as typeof fetch;
  const log = console.log;
  console.log = () => {};
  try {
    for (const h of ['00:25', '00:30', '11:20', '12:25']) await tick(at(h).getTime(), env, fake, async () => {});
    assert.equal(texts.length, 2);
    await tick(Date.parse('2026-12-23T00:25:00.000Z'), env, fake, async () => {});
    assert.equal(texts.length, 4);
  } finally {
    console.log = log;
  }
});
