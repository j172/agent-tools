// MSS-01: the `stock_update` kind (muse -> mall) and the optional `mall` identity. Existing kinds are covered by core.test.ts / http.test.ts and stay unchanged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { claimTask, completeTask, getTask, listTasks, postTask, MAX_PAYLOAD_BYTES } from '../src/core.ts';
import { parseTokens, identify } from '../src/auth.ts';
import { handle } from '../src/index.ts';
import { validateStockUpdate, STOCK_UPDATE_MAX_ROWS } from '../src/stockUpdate.ts';
import { T0, TEMPLATE, memDb } from './helpers.ts';

const row = (over: Record<string, unknown> = {}) => ({ item_id: '123456', stock: 3, observed_at: '2026-12-08T09:00:00+08:00', ...over });
const payload = (rows: unknown[] = [row()], shop: unknown = 'shopee') => ({ shop, rows });
const muse = (db: ReturnType<typeof memDb>, p: unknown, extra: Record<string, unknown> = {}) => postTask(db, 'muse', { to: 'mall', kind: 'stock_update', payload: p, ...extra }, T0);
const err = (r: { ok: boolean }) => (r.ok ? '' : (r as unknown as { error: string; detail?: string }).error + ' ' + ((r as unknown as { detail?: string }).detail ?? ''));

test('muse posts stock_update to mall; the task is stored addressed to mall', async () => {
  const db = memDb();
  const r = await muse(db, payload([row(), row({ item_id: '9', price: 120.5, title: '假面騎士 變身腰帶', listed: false })]), { key: 'sweep-2026-12-19' });
  assert.equal(r.ok, true);
  assert.equal(r.ok && r.task.to, 'mall');
  assert.equal(r.ok && r.task.from, 'muse');
  assert.equal((await muse(db, payload([row(), row({ item_id: '9' })]), { key: 'sweep-2026-12-19' })).ok && true, true); // same key = same task
  assert.equal((await db.all('SELECT * FROM tasks')).length, 1);
});

test('recipients and senders: only muse can post stock_update, and only to mall; nobody else can post to mall; mall posts nothing', async () => {
  const db = memDb();
  assert.match(err(await postTask(db, 'muse', { to: 'claude', kind: 'stock_update', payload: payload() }, T0)), /bad_recipient/);
  assert.match(err(await postTask(db, 'muse', { to: 'mall', kind: 'note', payload: { text: 'x' } }, T0)), /bad_recipient/);
  assert.match(err(await postTask(db, 'claude', { to: 'mall', kind: 'ping' }, T0)), /bad_recipient/);
  assert.match(err(await postTask(db, 'claude', { to: 'muse', kind: 'stock_update', payload: payload() }, T0)), /kind_not_allowed/);
  for (const kind of ['stock_update', 'note', 'ping', 'read_check']) {
    assert.equal((await postTask(db, 'mall', { to: 'muse', kind, payload: TEMPLATE }, T0)).ok, false, kind);
    assert.equal((await postTask(db, 'mall', { to: 'claude', kind, payload: TEMPLATE }, T0)).ok, false, kind);
  }
  assert.equal((await db.all('SELECT * FROM tasks')).length, 0);
});

test('mall claims and completes only its own mail; muse and claude never see or take it', async () => {
  const db = memDb();
  const t = await muse(db, payload());
  assert.equal(t.ok, true);
  const id = t.ok ? t.task.id : 0;
  assert.equal((await claimTask(db, 'claude', T0, 600) as { task: unknown }).task, null);
  assert.equal((await claimTask(db, 'muse', T0, 600) as { task: unknown }).task, null);
  const c = await claimTask(db, 'mall', T0, 600);
  assert.equal(c.ok && c.task?.id, id);
  assert.equal(c.ok && c.task?.kind, 'stock_update');
  assert.equal((await completeTask(db, 'muse', id, 'x', 'done', T0)).ok, false); // the sender cannot complete mall's mail
  assert.equal((await completeTask(db, 'claude', id, 'x', 'done', T0)).ok, false);
  const done = await completeTask(db, 'mall', id, 'applied 1, held 0', 'done', T0);
  assert.equal(done.ok && done.task.status, 'done');
  // muse (the sender) can read the outcome; claude (neither side) cannot
  const seen = await getTask(db, 'muse', id);
  assert.equal(seen.ok && seen.task.result, 'applied 1, held 0');
  assert.equal((await getTask(db, 'claude', id)).ok, false);
  assert.equal((await listTasks(db, 'claude', null, null) as { tasks: unknown[] }).tasks.length, 0);
  assert.equal((await listTasks(db, 'mall', null, null) as { tasks: unknown[] }).tasks.length, 1);
});

test('payload rules (spec §3): every bad batch is rejected and nothing is stored', async () => {
  const db = memDb();
  const many = Array.from({ length: STOCK_UPDATE_MAX_ROWS + 1 }, (_, i) => row({ item_id: String(i + 1) }));
  const bad: Array<[string, unknown]> = [
    ['unknown shop', payload([row()], 'ruten')],
    ['no shop', { rows: [row()] }],
    ['no rows', payload([])],
    ['rows not an array', { shop: 'shopee', rows: row() }],
    ['51 rows', payload(many)],
    ['extra top-level key', { ...payload(), note: 'x' }],
    ['unknown row key', payload([row({ display_name: 'x' })])],
    ['missing item_id', payload([{ stock: 1, observed_at: '2026-12-08T09:00:00+08:00' }])],
    ['bad item_id', payload([row({ item_id: 'a b' })])],
    ['negative stock', payload([row({ stock: -1 })])],
    ['fractional stock', payload([row({ stock: 1.5 })])],
    ['stock as string', payload([row({ stock: '3' })])],
    ['price 0', payload([row({ stock: undefined, price: 0 })])],
    ['negative price', payload([row({ price: -5 })])],
    ['empty title', payload([row({ title: '  ' })])],
    ['listed as string', payload([row({ listed: 'yes' })])],
    ['nothing to change', payload([{ item_id: '1', observed_at: '2026-12-08T09:00:00+08:00' }])],
    ['no observed_at', payload([{ item_id: '1', stock: 1 }])],
    ['observed_at without offset', payload([row({ observed_at: '2026-12-08T09:00:00' })])],
    ['observed_at in the future', payload([row({ observed_at: '2026-12-08T12:00:00Z' })])], // T0 is 10:00Z
    ['shopee_item_id on a shopee row', payload([row({ shopee_item_id: '77' })])],
    ['row is not an object', payload(['x'])],
  ];
  for (const [name, p] of bad) {
    const r = await muse(db, p);
    assert.equal(r.ok, false, name);
    assert.match(err(r), /bad_payload/, name);
  }
  assert.equal((await db.all('SELECT * FROM tasks')).length, 0);
});

test('payload rules: valid batches pass (stock only, price only, title only, listed only, iopen row with shopee_item_id, exactly 50 rows)', async () => {
  const at = '2026-12-08T09:00:00+08:00';
  const fifty = Array.from({ length: STOCK_UPDATE_MAX_ROWS }, (_, i) => ({ item_id: `i${i}`, stock: i, observed_at: at }));
  assert.equal(validateStockUpdate(payload(fifty), T0), null);
  for (const r of [{ stock: 0 }, { price: 1 }, { title: '新標題' }, { listed: true }, { stock: 1, price: 2.5, title: 't', listed: false, model_id: 'm1' }]) {
    assert.equal(validateStockUpdate(payload([{ item_id: '5', observed_at: at, ...r }]), T0), null, JSON.stringify(r));
  }
  assert.equal(validateStockUpdate(payload([{ item_id: 'ip-9', shopee_item_id: '123', price: 99, observed_at: at }], 'iopen'), T0), null);
  assert.equal(validateStockUpdate(payload([{ item_id: '5', stock: 1, observed_at: '2026-12-08T10:03:00Z' }]), T0), null); // within the 5 minute clock skew
});

test('size cap: 50 maximal rows (200-character Chinese titles, 64-character ids) fit under the stock_update cap and the 64 KiB request cap; other kinds keep the 16 KiB cap', async () => {
  const db = memDb();
  const title = '假'.repeat(100);
  const rows = Array.from({ length: 50 }, (_, i) => row({ item_id: `n${i}`, title }));
  assert.ok(new TextEncoder().encode(JSON.stringify(payload(rows))).length > MAX_PAYLOAD_BYTES);
  assert.equal((await muse(db, payload(rows))).ok, true);
  const id64 = (c: string) => c.repeat(64);
  const maximal = Array.from({ length: 50 }, (_, i) => ({ item_id: id64('a'), model_id: id64('b'), shopee_item_id: id64('c'), stock: 1_000_000, price: 9_999_999.99, title: '假'.repeat(200), listed: false, observed_at: '2026-12-08T09:00:00.123456+08:00' }));
  const bytes = new TextEncoder().encode(JSON.stringify(payload(maximal, 'iopen'))).length;
  assert.ok(bytes < 56 * 1024 && bytes < 64 * 1024 - 1024, `${bytes}`);
  assert.equal(validateStockUpdate(payload(maximal, 'iopen'), T0), null);
  assert.match(err(await postTask(db, 'muse', { to: 'claude', kind: 'note', payload: { text: 'a'.repeat(MAX_PAYLOAD_BYTES) } }, T0)), /payload_too_large/);
});

const CLAUDE = 'c'.repeat(8) + '-claude-token-0123456789';
const MUSE = 'm'.repeat(8) + '-muse-token-0123456789a';
const MALL = 'l'.repeat(8) + '-mall-token-0123456789ab';

test('tokens: the mall token is optional (a two-token secret still works) and never shared with another identity', async () => {
  assert.ok(await parseTokens(`claude:${CLAUDE},muse:${MUSE}`));
  const t3 = await parseTokens(`claude:${CLAUDE},muse:${MUSE},mall:${MALL}`);
  assert.ok(t3);
  assert.equal(await identify(`Bearer ${MALL}`, t3!), 'mall');
  assert.equal(await identify(`Bearer ${MUSE}`, t3!), 'muse');
  assert.equal(await parseTokens(`claude:${CLAUDE},mall:${MALL}`), null); // claude + muse are still required
  assert.equal(await parseTokens(`claude:${CLAUDE},muse:${MUSE},mall:${MUSE}`), null); // one token for two identities
  assert.equal(await parseTokens(`claude:${CLAUDE},muse:${MUSE},mall:${MALL},mall:${'z'.repeat(30)}`), null); // repeated identity
  assert.equal(await parseTokens(`claude:${CLAUDE},muse:${MUSE},mall:short`) !== null, true); // a too-short mall token is ignored, as for the others
});

test('over HTTP: muse posts, mall claims and completes with its own token; the muse token cannot claim mall mail', async () => {
  const db = memDb();
  const DB = {
    prepare(sql: string) {
      return { bind: (...p: unknown[]) => ({ all: async () => ({ results: await db.all(sql, p) }), run: async () => ({ meta: { changes: (await db.run(sql, p)).changes } }) }) };
    },
  };
  const e = { DB, TOKENS: `claude:${CLAUDE},muse:${MUSE},mall:${MALL}`, LEASE_SECONDS: '600' };
  const rpc = async (token: string, name: string, args: unknown) => {
    const r = await handle(new Request('https://x.test/mcp', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) }), e, T0);
    const j = (await r.json()) as { result: { content: { text: string }[] } };
    return JSON.parse(j.result.content[0].text) as Record<string, any>;
  };
  const posted = await rpc(MUSE, 'post_task', { to: 'mall', kind: 'stock_update', payload: payload(), key: 'k1' });
  assert.equal(posted.ok, true);
  assert.equal((await rpc(MUSE, 'claim_task', {})).task, null);
  const claimed = await rpc(MALL, 'claim_task', {});
  assert.equal(claimed.task.kind, 'stock_update');
  assert.equal((await rpc(MALL, 'complete_task', { id: claimed.task.id, result: 'applied 1', status: 'done' })).task.status, 'done');
  assert.equal((await rpc(MUSE, 'get_task', { id: claimed.task.id })).task.result, 'applied 1');
});
