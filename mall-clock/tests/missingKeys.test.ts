// With a key missing the Worker does nothing and ends without an error.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tick, type Env } from '../src/index.ts';

const all = { GITHUB_DISPATCH_TOKEN: 'g', TELEGRAM_BOT_TOKEN: 'b', TELEGRAM_CHAT_ID: 'c', UPTIMEROBOT_API_KEY: 'u' };

async function run(env: Partial<Env>, hhmm: string) {
  const urls: string[] = [];
  let writes = 0;
  const lines: string[] = [];
  const log = console.log;
  console.log = (l: string) => void lines.push(l);
  try {
    await tick(Date.parse(`2026-12-22T${hhmm}:00.000Z`), { STATE: { get: async () => null, put: async () => void writes++ }, ...env }, (async (url: string) => {
      urls.push(new URL(url).host);
      return new Response('{"data":[{"id":1,"friendlyName":"x","status":"DOWN"}]}', { status: 200 });
    }) as typeof fetch);
  } finally {
    console.log = log;
  }
  return { urls, writes, lines };
}

test('no GitHub token: the digest slot calls nothing and says it was skipped', async () => {
  const r = await run({}, '11:20');
  assert.deepEqual([r.urls, r.writes], [[], 0]);
  assert.match(r.lines.join(), /skipped/);
});

for (const key of ['UPTIMEROBOT_API_KEY', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID'] as const) {
  test(`no ${key}: the uptime relay calls nothing, writes nothing, logs nothing`, async () => {
    const r = await run({ ...all, [key]: undefined }, '11:30');
    assert.deepEqual(r, { urls: [], writes: 0, lines: [] });
  });
}

test('with every key the relay does run (so the tests above are not empty)', async () => {
  const r = await run(all, '11:30');
  assert.deepEqual(r.urls, ['api.uptimerobot.com', 'api.telegram.org']);
  assert.equal(r.writes, 1);
});
