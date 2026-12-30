// product_new / product_text / product_images (muse -> mall) and the kind filter of claim_task. All values are invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { claimTask, expireStale, postTask } from '../src/core.ts';
import { handleRpc } from '../src/mcp.ts';
import { PRODUCT_MAX_ROWS, validateProducts } from '../src/products.ts';
import { T0, memDb } from './helpers.ts';

// a made-up file name that is long enough for the credential scan to refuse it anywhere else
const PICTURE = `https://img.susercontent.com/file/${'x'.repeat(34)}`;
const base = { shop: 'shopee', item_id: '1000000001', observed_at: '2026-12-08T09:00:00+08:00' };
const full = (over: Record<string, unknown> = {}) => ({
  ...base, listed: true, short_link: 'https://s.shopee.tw/AAAAAAAAAA', title: '測試商品', price: 100, stock: 2, category: '測試分類', description: '全新。', images: [PICTURE], ...over,
});
const post = (db: ReturnType<typeof memDb>, kind: string, rows: unknown[]) => postTask(db, 'muse', { to: 'mall', kind, payload: { rows } }, T0);
const why = (over: Record<string, unknown>) => validateProducts('product_new')({ rows: [full(over)] }, T0) ?? '';
const kindOf = (r: Awaited<ReturnType<typeof claimTask>>) => (r.ok ? r.task?.kind ?? null : r.error);

test('the three kinds are stored for mall, with picture addresses the credential scan would otherwise refuse', async () => {
  const db = memDb();
  for (const [kind, row] of [['product_new', full({ iopen_prod_no: 'P123', work: '測試作品' })], ['product_text', { ...base, title: '新標題' }], ['product_images', { ...base, images: [PICTURE] }]] as const) {
    const r = await post(db, kind, [row]);
    assert.equal(r.ok, true, JSON.stringify(r));
  }
});

test('a bad row refuses the whole task with the row and the reason', async () => {
  for (const [over, reason] of [
    [{ images: [] }, /images: 1 to 9/], [{ images: undefined }, /missing field: images/], [{ price: undefined }, /missing field: price/], [{ price: 0 }, /price/],
    [{ short_link: 'https://example.com/x' }, /short_link/], [{ images: ['https://example.com/a.jpg'] }, /images\[0\]/], [{ images: [`${PICTURE}?w=1`] }, /images\[0\]/],
    [{ images: ['https://susercontent.com.example.com/a'] }, /images\[0\]/], [{ display_name: 'x' }, /unknown field/], [{ shop: 'iopen' }, /shop must be/],
    [{ item_id: '12.3' }, /item_id/], [{ listed: undefined }, /missing field: listed/], [{ description: `看 ${'a1'.repeat(20)}` }, /32 or more/],
    [{ observed_at: '2027-12-01T00:00:00+08:00' }, /future/],
  ] as const) assert.match(why(over), reason, JSON.stringify(over));
  const db = memDb();
  const r = await post(db, 'product_new', [full(), full({ price: -1 })]);
  assert.match(JSON.stringify(r), /rows\[1\]: price/);
  assert.match(JSON.stringify(await post(db, 'product_text', [base])), /nothing to change/);
  assert.match(JSON.stringify(await post(db, 'product_text', [{ ...base, price: 5 }])), /unknown field: price/);
  assert.match(JSON.stringify(await post(db, 'product_images', [base])), /missing field: images/);
  assert.match(JSON.stringify(await post(db, 'product_new', Array.from({ length: PRODUCT_MAX_ROWS + 1 }, () => ({ ...base })))), /at most 50/);
  assert.match(JSON.stringify(await post(db, 'product_new', [full({ description: 'password: hunter2secret' })])), /no_secrets_in_tasks/);
  assert.equal((await db.all('SELECT * FROM tasks')).length, 0);
});

test('unclaimed product tasks expire after 7 days', async () => {
  const db = memDb();
  await post(db, 'product_new', [full()]);
  await post(db, 'product_text', [{ ...base, title: 'a' }]);
  await post(db, 'product_images', [{ ...base, images: [PICTURE] }]);
  assert.equal(await expireStale(db, new Date(T0.getTime() + 8 * 86_400_000)), 3);
});

async function twoWaiting() {
  const db = memDb();
  await post(db, 'product_new', [full()]);
  await postTask(db, 'muse', { to: 'mall', kind: 'stock_update', payload: { shop: 'shopee', rows: [{ item_id: '1000000001', stock: 1, observed_at: base.observed_at }] } }, T0);
  return db;
}

test('claim_task with a kind takes only that kind, past an older task of another kind; without one it takes the oldest', async () => {
  const db = await twoWaiting();
  assert.equal(kindOf(await claimTask(db, 'mall', T0, 600, 'stock_update')), 'stock_update');
  assert.equal(kindOf(await claimTask(db, 'mall', T0, 600, 'stock_update')), null);
  assert.equal(kindOf(await claimTask(db, 'mall', T0, 600)), 'product_new');
  assert.equal(kindOf(await claimTask(await twoWaiting(), 'mall', T0, 600)), 'product_new');
});

test('the filter also holds when a lease ran out', async () => {
  const db = await twoWaiting();
  await claimTask(db, 'mall', T0, 600);
  assert.equal(kindOf(await claimTask(db, 'mall', new Date(T0.getTime() + 700_000), 600, 'stock_update')), 'stock_update');
});

test('an unknown or malformed kind is refused and nothing is claimed; a kind reaches only its recipient', async () => {
  const db = await twoWaiting();
  for (const kind of ['nope', '', null, 5, ['stock_update'], 'note']) assert.equal(kindOf(await claimTask(db, 'mall', T0, 600, kind)), 'bad_kind', String(kind));
  assert.equal(kindOf(await claimTask(db, 'claude', T0, 600, 'stock_update')), 'bad_kind');
  assert.equal((await db.all("SELECT * FROM tasks WHERE status = 'claimed'")).length, 0);
});

test('the filter arrives through the tool call', async () => {
  const db = await twoWaiting();
  const call = async (args: Record<string, unknown>) => {
    const out = (await handleRpc(db, 'mall', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'claim_task', arguments: args } }, T0, 600)) as { result: { content: { text: string }[] } };
    return JSON.parse(out.result.content[0].text) as { ok: boolean; error?: string; task?: { kind: string } };
  };
  assert.equal((await call({ kind: 'nope' })).error, 'bad_kind');
  assert.equal((await call({ kind: 'stock_update' })).task?.kind, 'stock_update');
});
