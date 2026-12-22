import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { DISPATCH_URL, dispatch, MODES, RETRY_AFTER_MS, type Fetch } from '../src/core.ts';

function fake(statuses: number[]) {
  const calls: { url: string; init: Parameters<Fetch>[1] }[] = [];
  const waits: number[] = [];
  const fetchFn: Fetch = async (url, init) => (calls.push({ url, init }), { status: statuses.shift()! });
  return { calls, waits, run: (cron: string, token: string | undefined = 'tkn') => dispatch(cron, token, fetchFn, async (ms) => void waits.push(ms)) };
}

test('each cron starts the workflow on main with its mode', async () => {
  for (const [cron, mode] of Object.entries(MODES)) {
    const f = fake([204]);
    assert.equal((await f.run(cron)).ok, true);
    assert.equal(f.calls[0].url, DISPATCH_URL);
    assert.deepEqual(JSON.parse(f.calls[0].init.body), { ref: 'main', inputs: { mode } });
    assert.ok(f.calls[0].init.headers['User-Agent']);
  }
});

test('one retry after 60 s on 5xx, never on 4xx, and no third try', async () => {
  const a = fake([502, 204]);
  assert.equal((await a.run('17 11 * * *')).ok, true);
  assert.deepEqual([a.calls.length, a.waits], [2, [RETRY_AFTER_MS]]);
  const b = fake([500, 503, 204]);
  assert.equal((await b.run('17 11 * * *')).ok, false);
  assert.equal(b.calls.length, 2);
  const c = fake([401]);
  assert.equal((await c.run('17 11 * * *')).ok, false);
  assert.equal(c.calls.length, 1);
});

test('no token or an unknown cron sends nothing, and the token is never logged', async () => {
  const f = fake([204]);
  assert.equal((await f.run('17 11 * * *', '')).ok, false);
  assert.equal((await f.run('* * * * *')).ok, false);
  assert.equal(f.calls.length, 0);
  assert.doesNotMatch((await f.run('17 11 * * *', 'secret-value')).line, /secret-value/);
});

test('the wrangler example has exactly the crons the code knows', () => {
  const text = fs.readFileSync(new URL('../wrangler.example.jsonc', import.meta.url), 'utf8').replace(/^\s*\/\/.*$/gm, '');
  assert.deepEqual(JSON.parse(text).triggers.crons.sort(), Object.keys(MODES).sort());
});
