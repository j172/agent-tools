import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DISPATCH_URL, RETRY_DELAY_MS, SITES, UP, type SiteState, decide, digestModeAt, dispatchDigest, probeSite, runUptime } from '../src/core.ts';
import { tick, type Env } from '../src/index.ts';

const at = (hhmm: string) => new Date(`2026-12-22T${hhmm}:00.000Z`);
const answer = (status: number) => async () => new Response('x', { status });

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

test('state machine: two failures alert once, then quiet, then one recovery line', () => {
  const site = SITES[0];
  const down = { ok: false as const, why: 'HTTP 503' };
  const first = decide(site, UP, down, at('00:00'));
  assert.equal(first.message, null);
  const second = decide(site, first.next, down, at('00:05'));
  assert.match(second.message ?? '', /mall\.j172\.tw 無法連線\n狀況：HTTP 503\n開始：2026-12-22 08:00（台灣時間）/);
  const third = decide(site, second.next, down, at('00:10'));
  assert.equal(third.message, null);
  assert.deepEqual(third.next, second.next, 'nothing to write while it stays down');
  const back = decide(site, third.next, { ok: true }, at('00:15'));
  assert.match(back.message ?? '', /已恢復/);
  assert.deepEqual(back.next, UP);
  assert.equal(decide(site, UP, { ok: true }, at('00:20')).message, null);
  assert.equal(decide(site, first.next, { ok: true }, at('00:05')).message, null, 'a single blip says nothing');
});

test('probe: non-200 and a slow answer are failures; the URL is cache-busted and uses the honest UA', async () => {
  let seen: { url: string; ua: string } | null = null;
  const ok = await probeSite('https://mall.j172.tw/', (async (url: string, init: RequestInit) => {
    seen = { url, ua: (init.headers as Record<string, string>)['user-agent'] };
    return new Response('x', { status: 200 });
  }) as typeof fetch, at('00:00'));
  assert.deepEqual(ok, { ok: true });
  assert.match(seen!.url, /^https:\/\/mall\.j172\.tw\/\?uptime=\d+$/);
  assert.equal(seen!.ua, 'data-research-bot/1.0');
  assert.deepEqual(await probeSite('https://mall.j172.tw/', answer(503) as typeof fetch, at('00:00')), { ok: false, why: 'HTTP 503' });
  const slow = (async (_u: string, init: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      const keepAlive = setTimeout(() => {}, 1000);
      init.signal!.addEventListener('abort', () => {
        clearTimeout(keepAlive);
        reject(init.signal!.reason);
      });
    })) as typeof fetch;
  assert.deepEqual(await probeSite('https://mall.j172.tw/', slow, at('00:00'), 20), { ok: false, why: '逾時（超過 10 秒）' });
});

function harness(statusByHost: Record<string, number>, sendOk = () => true) {
  const store = new Map<string, SiteState>();
  const sent: string[] = [];
  let writes = 0;
  const step = (hhmm: string) =>
    runUptime(SITES, at(hhmm), {
      fetch: (async (url: string) => new Response('x', { status: statusByHost[new URL(url).hostname] ?? 200 })) as typeof fetch,
      load: async (k) => store.get(k) ?? null,
      save: async (k, s) => void (store.set(k, s), writes++),
      notify: async (t) => (sendOk() ? (sent.push(t), true) : false),
      log: () => {},
    });
  return { step, sent, store, writes: () => writes };
}

test('each site is tracked separately, and healthy ticks write nothing', async () => {
  const status: Record<string, number> = { 'health.j172.tw': 503 };
  const h = harness(status);
  await h.step('00:00');
  await h.step('00:05');
  await h.step('00:10');
  assert.equal(h.sent.length, 1);
  assert.match(h.sent[0], /health\.j172\.tw/);
  assert.equal(h.writes(), 2);
  status['health.j172.tw'] = 200;
  await h.step('00:15');
  await h.step('00:20');
  assert.equal(h.sent.length, 2);
  assert.equal(h.writes(), 3);
});

test('an alert or recovery line that fails to send is sent on a later tick', async () => {
  const status: Record<string, number> = { 'j172.tw': 500 };
  let up = false;
  const h = harness(status, () => up);
  await h.step('00:00');
  await h.step('00:05');
  assert.equal(h.sent.length, 0);
  up = true;
  await h.step('00:10');
  assert.equal(h.sent.length, 1);
  up = false;
  status['j172.tw'] = 200;
  await h.step('00:15');
  up = true;
  await h.step('00:20');
  assert.equal(h.sent.length, 2);
  assert.match(h.sent[1], /已恢復/);
});

test('tick: dispatches on a slot, skips without a token, and test mode probes only the test URL', async () => {
  const urls: string[] = [];
  const fake = (async (url: string) => {
    urls.push(url);
    return new Response(null, { status: url === DISPATCH_URL ? 204 : 200 });
  }) as typeof fetch;
  const env = (extra: Partial<Env>): Env => ({ STATE: { get: async () => null, put: async () => {} }, UPTIME_ENABLED: 'on', ...extra });
  await tick(at('11:20').getTime(), env({ GITHUB_DISPATCH_TOKEN: 't' }), fake);
  assert.equal(urls.filter((u) => u === DISPATCH_URL).length, 1);
  assert.equal(urls.length, SITES.length + 1);
  urls.length = 0;
  await tick(at('11:20').getTime(), env({}), fake);
  assert.equal(urls.includes(DISPATCH_URL), false);
  urls.length = 0;
  await tick(at('11:25').getTime(), env({ GITHUB_DISPATCH_TOKEN: 't', UPTIME_TEST_URL: 'https://dead.example/' }), fake);
  assert.equal(urls.length, 1);
  assert.match(urls[0], /^https:\/\/dead\.example\//);
  urls.length = 0;
  await tick(at('11:20').getTime(), env({ GITHUB_DISPATCH_TOKEN: 't', UPTIME_ENABLED: undefined }), fake);
  assert.deepEqual(urls, [DISPATCH_URL], 'uptime is off by default; the digest still goes');
});
