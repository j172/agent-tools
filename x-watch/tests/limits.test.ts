import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blocked, book, CALL_USD, freshDay, MONTH_DAYS, type DayUse } from '../src/core.ts';
import worker, { round, type Env } from '../src/index.ts';

const NOW = Date.parse('2026-12-24T04:00:00Z');
const l = { postsPerDay: 200, usdPerDay: 1 };
const day = (over: Partial<DayUse> = {}): DayUse => ({ day: '2026-12-24', posts: 0, usd: 0, failures: 0, ...over });
const makeEnv = (over: object = {}) => {
  const kv = new Map<string, string>();
  return { kv, STATE: { get: async (k: string) => kv.get(k) ?? null, put: async (k: string, v: string) => void kv.set(k, v) }, XAI_API_KEY: 'k', GROUPS: [{ name: 'a', handles: ['x'] }], MODEL: 'm', POSTS_PER_DAY: 200, USD_PER_DAY: 1, ...over } as unknown as Env & { kv: Map<string, string> };
};

test('a missing, misspelled or useless limit stops every call', async () => {
  for (const bad of [undefined, null, NaN, Infinity, 0, -1, '1', 'one']) for (const key of ['POSTS_PER_DAY', 'USD_PER_DAY']) {
    let calls = 0;
    const run = await round(makeEnv({ [key]: bad }), NOW, (async () => { calls++; return new Response('{}'); }) as unknown as typeof fetch);
    assert.equal(calls, 0, `${key}=${bad}`);
    assert.match(run.groups[0]!.note, /missing or no number/);
  }
});

test('a call goes out only when its possible cost still fits the day', () => {
  assert.equal(blocked(day({ usd: 1 - CALL_USD }), l), null);
  assert.match(blocked(day({ usd: 1 - CALL_USD + 0.01 }), l)!, /daily limit of US\$1/);
});

test('the month has its own limit, goes on over days and starts again on the 1st', () => {
  const use = day();
  book(use, 0.4, 3);
  assert.deepEqual([use.usd, use.monthUsd, use.posts], [0.4, 0.4, 3]);
  const next = freshDay(use, Date.parse('2026-12-25T00:00:01Z'));
  assert.deepEqual([next.usd, next.monthUsd], [0, 0.4]);
  assert.match(blocked({ ...next, monthUsd: MONTH_DAYS }, l)!, /monthly limit of US\$20/);
  assert.equal(freshDay({ ...next, monthUsd: 9 }, Date.parse('2027-01-01T00:00:01Z')).monthUsd, 0);
  assert.equal(freshDay(day({ usd: 0.42 }), Date.parse('2026-12-25T00:00:01Z')).monthUsd, 0.42);
});

test('a call without a bill is booked, never as zero', async () => {
  for (const call of [async () => new Response('x', { status: 500 }), async () => { throw new DOMException('t', 'TimeoutError'); }]) {
    const env = makeEnv();
    await round(env, NOW, call as unknown as typeof fetch);
    const use = JSON.parse(env.kv.get('use')!) as DayUse;
    assert.deepEqual([use.usd, use.monthUsd, use.failures], [CALL_USD, CALL_USD, 1]);
  }
});

test('the public files do not show what was spent', async () => {
  const env = makeEnv();
  await round(env, NOW, (async () => new Response('x', { status: 500 })) as unknown as typeof fetch);
  for (const f of ['latest', 'runs']) {
    const body = await (await worker.fetch(new Request(`https://w/${f}.json`), env)).text();
    assert.ok(body.includes('"group"') && !/usd/i.test(body), f);
  }
});
