import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DISPATCH_URL, MONITORS_URL, RETRY_DELAY_MS, type Outages, digestModeAt, dispatchDigest, readMonitors, runUptime } from '../src/core.ts';
import { tick, type Env } from '../src/index.ts';

const at = (hhmm: string) => new Date(`2026-12-22T${hhmm}:00.000Z`);
test('digest slots: three times a day, on five-minute ticks only', () => {
  assert.equal(digestModeAt(at('00:25')), 'instant');
  assert.equal(digestModeAt(at('11:20')), 'digest');
  assert.equal(digestModeAt(at('12:25')), 'instant');
  const day = Array.from({ length: 288 }, (_, i) => digestModeAt(new Date(Date.UTC(2026, 11, 22, 0, i * 5))));
  assert.equal(day.filter(Boolean).length, 3);
});

test('dispatch: main branch with the mode; one retry after 60 s on 5xx only', async () => {
  const calls: Array<{ url: string; body: string }> = [];
  const waits: number[] = [];
  const run = (statuses: number[]) => {
    calls.length = 0;
    waits.length = 0;
    return dispatchDigest('instant', {
      token: 't',
      fetch: (async (url: string, init: RequestInit) => {
        calls.push({ url, body: String(init.body) });
        return new Response(null, { status: statuses[calls.length - 1] });
      }) as typeof fetch,
      sleep: async (ms) => void waits.push(ms),
      log: () => {},
    });
  };
  assert.equal(await run([204]), true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, DISPATCH_URL);
  assert.deepEqual(JSON.parse(calls[0].body), { ref: 'main', inputs: { mode: 'instant' } });
  assert.equal(await run([502, 204]), true);
  assert.deepEqual([calls.length, waits], [2, [RETRY_DELAY_MS]]);
  assert.equal(await run([503, 503]), false);
  assert.equal(calls.length, 2);
  assert.equal(await run([401]), false);
  assert.equal(calls.length, 1);
});

const monitor = (id: number, status: string, extra: object = {}) => ({ id, friendlyName: `site-${id}`, status, ...extra });
const list = (...data: object[]) => (async () => new Response(JSON.stringify({ data, nextLink: null }), { status: 200 })) as unknown as typeof fetch;

function harness(sendOk = () => true) {
  let stored: Outages | null = null;
  const sent: string[] = [];
  const logs: string[] = [];
  let writes = 0;
  const step = (hhmm: string, fetchImpl: typeof fetch) =>
    runUptime(at(hhmm), {
      key: 'k',
      fetch: fetchImpl,
      load: async () => stored,
      save: async (o) => void ((stored = o), writes++),
      notify: async (t) => (sendOk() ? (sent.push(t), true) : false),
      log: (l) => logs.push(l),
    });
  return { step, sent, logs, writes: () => writes };
}

test('the call: v3 monitor list with the read-only key as a bearer token', async () => {
  let seen: unknown = null;
  await readMonitors('k', (async (url: string, init: RequestInit) => {
    seen = [url, (init.headers as Record<string, string>).authorization, init.method ?? 'GET'];
    return new Response('{"data":[]}', { status: 200 });
  }) as typeof fetch);
  assert.deepEqual(seen, [MONITORS_URL, 'Bearer k', 'GET']);
});

test('one message on the first DOWN, quiet while down, one when UP again; Taiwan time', async () => {
  const h = harness();
  await h.step('00:00', list(monitor(1, 'UP'), monitor(2, 'LOOKS_DOWN')));
  assert.deepEqual([h.sent.length, h.writes()], [0, 0]);
  await h.step('00:05', list(monitor(1, 'DOWN', { currentStateDuration: 120 }), monitor(2, 'UP')));
  assert.equal(h.sent[0], '🔴 site-1 無法連線\n開始：2026-12-22 08:03（台灣時間）');
  await h.step('00:10', list(monitor(1, 'DOWN'), monitor(2, 'UP')));
  await h.step('00:15', list(monitor(1, 'LOOKS_DOWN'), monitor(2, 'UP')));
  assert.deepEqual([h.sent.length, h.writes()], [1, 1]);
  await h.step('00:20', list(monitor(1, 'UP'), monitor(2, 'UP')));
  assert.match(h.sent[1], /site-1 已恢復[\s\S]*中斷起點：2026-12-22 08:03/);
  assert.deepEqual([h.sent.length, h.writes()], [2, 2]);
});

test('UptimeRobot not answering is never reported as our site being down, and keeps the known state', async () => {
  const h = harness();
  await h.step('00:00', list(monitor(1, 'DOWN')));
  const broken: Array<typeof fetch> = [
    (async () => { throw Object.assign(new Error('x'), { name: 'TimeoutError' }); }) as unknown as typeof fetch,
    (async () => new Response('busy', { status: 503 })) as unknown as typeof fetch,
    (async () => new Response('', { status: 429 })) as unknown as typeof fetch,
    (async () => new Response('<html>', { status: 200 })) as unknown as typeof fetch,
    (async () => new Response('{"stat":"fail"}', { status: 200 })) as unknown as typeof fetch,
  ];
  for (const f of broken) await h.step('00:05', f);
  assert.deepEqual([h.sent.length, h.writes()], [1, 1]);
  assert.equal(h.logs.filter((l) => l.includes('did not answer')).length, broken.length);
  await h.step('00:35', list(monitor(1, 'DOWN')));
  assert.equal(h.sent.length, 1, 'no second alert after the API comes back');
});

test('the log shows how many monitors were read and any status we do not know', async () => {
  const h = harness();
  await h.step('00:00', list(monitor(1, 'UP'), monitor(2, 'DOWN')));
  assert.equal(h.logs.at(-1), '[mall-clock] monitors read=2 understood=2');
  await h.step('00:05', list({ id: 1, friendlyName: 'a', status: 9 }, { id: 2, friendlyName: 'b', status: 2 }));
  assert.equal(h.logs.at(-1), '[mall-clock] monitors read=2 understood=0 unknown-status=9,2');
  await h.step('00:10', list(monitor(1, 'UP'), monitor(3, 'SEEMS_DOWN')));
  assert.equal(h.logs.at(-1), '[mall-clock] monitors read=2 understood=1 unknown-status="SEEMS_DOWN"');
});

test('a message that cannot be sent is retried; a paused monitor is forgotten', async () => {
  let up = false;
  const h = harness(() => up);
  await h.step('00:00', list(monitor(1, 'DOWN')));
  assert.equal(h.writes(), 2); // written before sending, taken back when Telegram refused
  up = true;
  await h.step('00:05', list(monitor(1, 'DOWN')));
  assert.equal(h.sent.length, 1);
  await h.step('00:10', list(monitor(1, 'PAUSED')));
  await h.step('00:15', list(monitor(1, 'UP')));
  assert.equal(h.sent.length, 1);
});

test('tick: the relay is off until its key is set; the digest goes on its own and survives a relay error', async () => {
  const urls: string[] = [];
  const fake = (async (url: string) => {
    urls.push(url);
    return url === DISPATCH_URL ? new Response(null, { status: 204 }) : new Response('{"data":[]}', { status: 200 });
  }) as typeof fetch;
  const env = (extra: Partial<Env>): Env => ({ STATE: { get: async () => { throw new Error('kv'); }, put: async () => {} }, ...extra });
  await tick(at('11:20').getTime(), env({ GITHUB_DISPATCH_TOKEN: 't' }), fake);
  assert.deepEqual(urls, [DISPATCH_URL]);
  urls.length = 0;
  await tick(at('11:20').getTime(), env({ GITHUB_DISPATCH_TOKEN: 't', UPTIMEROBOT_API_KEY: 'k', TELEGRAM_BOT_TOKEN: 'b', TELEGRAM_CHAT_ID: 'c' }), fake);
  assert.deepEqual(urls.sort(), [MONITORS_URL, DISPATCH_URL].sort());
  urls.length = 0;
  await tick(at('11:25').getTime(), env({}), fake);
  assert.deepEqual(urls, []);
});
