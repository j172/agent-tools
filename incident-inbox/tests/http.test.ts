import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../src/index.ts';
import { parseTokens, identify } from '../src/auth.ts';
import { GOOD, T0, memDb } from './helpers.ts';

const tok = (n: string) => `${n}-token-0123456789-abcdefghij`;
const TOKENS = ['mall', 'health', 'mallsa', 'hsa', 'routine'].map((n) => `${n}:${tok(n)}`).join(',');

function env(tokens: string | null = TOKENS) {
  const db = memDb();
  const DB = { prepare: (sql: string) => ({ bind: (...p: unknown[]) => ({ all: async () => ({ results: await db.all(sql, p) }), run: async () => ({ meta: { changes: (await db.run(sql, p)).changes } }) }) }) };
  return { DB, TOKENS: tokens ?? undefined };
}
const req = (path: string, body: unknown, who?: string, method = 'POST') =>
  new Request('https://x.test' + path, { method, headers: { ...(who ? { authorization: `Bearer ${tok(who)}` } : {}), 'content-type': 'application/json' }, body: method === 'POST' ? JSON.stringify(body) : undefined });

test('GET /health is open; unknown path 404; wrong method 405', async () => {
  const e = env();
  assert.equal(await (await handle(new Request('https://x.test/health'), e, T0)).text(), 'ok');
  assert.equal((await handle(req('/nope', {}, 'health'), e, T0)).status, 404);
  assert.equal((await handle(req('/incident', {}, 'health', 'GET'), e, T0)).status, 405);
});

test('auth: missing or wrong token = empty 401; unconfigured = 500', async () => {
  const e = env();
  for (const r of [req('/incident', GOOD), new Request('https://x.test/incident', { method: 'POST', headers: { authorization: 'Bearer wrong' }, body: '{}' })]) {
    const res = await handle(r, e, T0);
    assert.equal(res.status, 401); assert.equal(await res.text(), '');
  }
  assert.equal((await handle(req('/incident', GOOD, 'health'), env(null), T0)).status, 500);
});

test('POST /incident: 200 {ok,id,deduped}, upsert, 400/403 on bad input', async () => {
  const e = env();
  const a = await (await handle(req('/incident', GOOD, 'health'), e, T0)).json() as any;
  assert.deepEqual([a.ok, a.deduped], [true, false]);
  const b = await (await handle(req('/incident', GOOD, 'health'), e, T0)).json() as any;
  assert.deepEqual([b.deduped, b.id], [true, a.id]);
  assert.equal((await handle(req('/incident', { ...GOOD, kind: 'x' }, 'health'), e, T0)).status, 400);
  assert.equal((await handle(req('/incident', GOOD, 'mall'), e, T0)).status, 403);
  assert.equal((await handle(req('/incident', { ...GOOD, summary: 'password=abc' }, 'health'), e, T0)).status, 400);
});

test('bad JSON and oversize bodies', async () => {
  const e = env();
  const r = new Request('https://x.test/incident', { method: 'POST', headers: { authorization: `Bearer ${tok('health')}` }, body: '{nope' });
  assert.equal((await handle(r, e, T0)).status, 400);
  const big = new Request('https://x.test/incident', { method: 'POST', headers: { authorization: `Bearer ${tok('health')}` }, body: JSON.stringify({ pad: 'x'.repeat(17000) }) });
  assert.equal((await handle(big, e, T0)).status, 413);
});

test('POST /heartbeat and MCP flow for hsa', async () => {
  const e = env();
  assert.equal((await handle(req('/heartbeat', { site: 'mall', source: 'pc', intervalSeconds: 600 }, 'mall'), e, T0)).status, 200);
  const a = await (await handle(req('/incident', GOOD, 'health'), e, T0)).json() as any;
  const call = async (who: string, name: string, args: object) => {
    const res = await (await handle(req('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, who), e, T0)).json() as any;
    return JSON.parse(res.result.content[0].text);
  };
  assert.equal((await call('hsa', 'list_incidents', {})).incidents.length, 1);
  assert.equal((await call('hsa', 'claim_incident', { id: a.id })).ok, true);
  assert.equal((await call('hsa', 'resolve_incident', { id: a.id, resolution: 'fixed' })).incident.status, 'resolved');
  assert.equal((await call('mallsa', 'claim_incident', { id: a.id })).ok, false);
});

test('tokens: duplicate identity, shared token, short token, missing identity all invalid', async () => {
  const names = ['mall', 'health', 'mallsa', 'hsa', 'routine'];
  assert.ok(await parseTokens(TOKENS));
  assert.equal(await parseTokens(TOKENS + `,mall:${tok('other')}`), null);
  assert.equal(await parseTokens(names.map((n) => `${n}:${tok('same')}`).join(',')), null);
  assert.equal(await parseTokens(names.map((n, i) => `${n}:${i ? tok(n) : 'short'}`).join(',')), null);
  assert.equal(await parseTokens(names.slice(1).map((n) => `${n}:${tok(n)}`).join(',')), null);
  const t = (await parseTokens(TOKENS))!;
  assert.equal(await identify(`Bearer ${tok('hsa')}`, t), 'hsa');
  assert.equal(await identify('Bearer nope', t), null);
});

test('tokens: trailing CRLF on the secret (PowerShell stdin) does not change the last token', async () => {
  const names = ['mall', 'health', 'mallsa', 'hsa', 'routine'];
  const t = (await parseTokens(names.map((n) => `${n}:${tok(n)}`).join(',') + '\r\n'))!;
  assert.equal(await identify(`Bearer ${tok('routine')}`, t), 'routine');
});
