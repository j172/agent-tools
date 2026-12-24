import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blocked, buildRequest, freshDay, readPosts, timeOfId, useOf } from '../src/core.ts';
import worker, { round, type Env } from '../src/index.ts';

const g = { name: 'a', handles: ['HKR20_official', 'p_bandai'] };
const ID = '2135933598423564374'; // 2026-12-24T03:00:28Z
const T = timeOfId(ID), NOW = T + 3600e3, SINCE = T - 3600e3;
const answer = (rows: unknown, usage: object = { cost_in_usd_ticks: 1234000000, server_side_tool_usage_details: { x_posts_fetched: 7 } }) => ({ output: [{ content: [{ type: 'output_text', text: typeof rows === 'string' ? rows : JSON.stringify(rows) }] }], usage });
const row = { account: '@hkr20_official', id: ID, whatsNew: 'new <b>work</b>', named: '1/16' };

test('the time comes from the post number', () => assert.equal(new Date(T).toISOString().slice(0, 16), '2026-12-24T03:00'));

test('the request holds only the group and whole days, end day not included', () => {
  const r = buildRequest(g, SINCE, NOW, 'm') as any;
  assert.deepEqual(r.tools, [{ type: 'x_search', allowed_x_handles: g.handles, from_date: '2026-12-24', to_date: '2026-12-25' }]);
  assert.throws(() => buildRequest({ name: 'x', handles: Array(21).fill('a') }, SINCE, NOW, 'm'));
});

test('only posts of the group, with a real number, in the window, once', () => {
  const r = readPosts(answer([row, row, { ...row, account: 'stranger' }, { ...row, id: '12' }, { ...row, id: '1935933598423564374' }]), g, SINCE, NOW);
  assert.equal(r.posts.length, 1);
  assert.equal(r.dropped, 4);
  assert.equal(r.posts[0]!.url, `https://x.com/HKR20_official/status/${ID}`);
  assert.equal(r.posts[0]!.whatsNew, 'new b work /b');
});

test('an answer that is no list is a failure, an empty list is not', () => {
  assert.equal(readPosts(answer('sorry'), g, SINCE, NOW).readable, false);
  assert.deepEqual(readPosts(answer([]), g, SINCE, NOW), { posts: [], dropped: 0, readable: true });
});

test('cost as reported; an unknown cost is never zero', () => {
  assert.deepEqual(useOf(answer([])), { usd: 0.1234, fetched: 7 });
  assert.equal(useOf({ usage: {} }).usd, 0.05);
});

test('limits and the stop after two failures, new day starts at zero', () => {
  const l = { postsPerDay: 10, usdPerDay: 1 }, d = { day: '2026-12-24', posts: 0, usd: 0, failures: 0 };
  assert.equal(blocked(d, l), null);
  assert.match(blocked({ ...d, posts: 10 }, l)!, /10 posts/);
  assert.match(blocked({ ...d, usd: 1 }, l)!, /US\$1/);
  assert.match(blocked({ ...d, failures: 2 }, l)!, /two failures/);
  assert.equal(freshDay({ ...d, failures: 2 }, Date.parse('2026-12-25T00:00:01Z')).failures, 0);
});

const makeEnv = (over: Partial<Env> = {}): Env & { kv: Map<string, string> } => {
  const kv = new Map<string, string>();
  return { kv, STATE: { get: async (k) => kv.get(k) ?? null, put: async (k, v) => void kv.set(k, v) }, XAI_API_KEY: 'k', GROUPS: [g, { name: 'b', handles: ['x'] }, { name: 'c', handles: ['y'] }], MODEL: 'm', POSTS_PER_DAY: 200, USD_PER_DAY: 1, ...over };
};

test('a good round is stored, served, and moves the window; reading never searches', async () => {
  const env = makeEnv(); let calls = 0;
  const call = (async () => { calls++; return new Response(JSON.stringify(answer(calls === 1 ? [row] : []))); }) as unknown as typeof fetch;
  const run = await round(env, NOW, call);
  assert.equal(calls, 3);
  assert.equal(run.groups[0]!.posts.length, 1);
  assert.equal(env.kv.get('since:a'), String(NOW));
  const served = await (await worker.fetch(new Request('https://w/latest.json'), env)).json() as any;
  assert.equal(served.groups[0].posts[0].id, ID);
  assert.equal((await worker.fetch(new Request('https://w/latest.json', { method: 'POST' }), env)).status, 405);
  assert.equal((await worker.fetch(new Request('https://w/run'), env)).status, 404);
  assert.equal(calls, 3);
});

test('two failures end the round, the window stays, the key is never in the result', async () => {
  const env = makeEnv({ XAI_API_KEY: 'secret-key-value' }); let calls = 0;
  const call = (async () => { calls++; return new Response('secret-key-value', { status: 500 }); }) as unknown as typeof fetch;
  const run = await round(env, NOW, call);
  assert.equal(calls, 2);
  assert.match(run.groups[2]!.note, /two failures/);
  assert.equal(env.kv.has('since:a'), false);
  assert.ok(![...env.kv.values()].join().includes('secret-key-value'));
});

test('without a key nothing is called', async () => {
  let calls = 0;
  const run = await round(makeEnv({ XAI_API_KEY: undefined }), NOW, (async () => { calls++; return new Response('{}'); }) as unknown as typeof fetch);
  assert.equal(calls, 0);
  assert.equal(run.groups[0]!.note, 'no key stored');
});
