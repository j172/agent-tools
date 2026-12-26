// Q2853: the `product_new` kind (muse -> mall).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { claimTask, expireStale, postTask } from '../src/core.ts';
import { PRODUCT_NEW_MAX_ROWS, validateProductNew } from '../src/productNew.ts';
import { T0, memDb } from './helpers.ts';

// a real-shaped picture name: 32 characters, which the credential scan would refuse
const PICTURE = 'https://s-cf-tw.shopeesz.com/file/tw-11134207-820lg-mwnya9p7g84110';
const row = (over: Record<string, unknown> = {}) => ({
  item_id: '23456789012', observed_at: '2026-12-08T09:00:00+08:00', link: 'https://s.shopee.tw/10tTXIlUTx',
  title: '假面騎士 Build 滿裝瓶 手機殼', price: 390, stock: 2, category: '手機殼', description: '全新現貨。', images: [PICTURE],
  work: '假面騎士Build', ...over,
});
const post = (db: ReturnType<typeof memDb>, rows: unknown[] = [row()], shop: unknown = 'shopee') => postTask(db, 'muse', { to: 'mall', kind: 'product_new', payload: { shop, rows } }, T0);
const why = (over: Record<string, unknown>) => validateProductNew({ shop: 'shopee', rows: [row(over)] }, T0) ?? '';

test('a full row with real picture addresses is stored for mall, and mall can claim it', async () => {
  const db = memDb();
  const r = await post(db, [row(), row({ item_id: '23456789013', images: [PICTURE, `${PICTURE}a`], iopen_item_id: 'A-1' })]);
  assert.equal(r.ok, true);
  const claimed = await claimTask(db, 'mall', T0, 600);
  assert.equal(claimed.ok && claimed.task?.kind, 'product_new');
});

test('a missing picture or price, another link, a foreign picture and an unknown field are refused with the reason, and nothing is stored', async () => {
  for (const [over, reason] of [
    [{ images: [] }, /at least one picture/], [{ images: undefined }, /at least one picture/], [{ price: undefined }, /price: missing/], [{ price: 0 }, /price: missing/],
    [{ link: 'https://shopee.tw/product/1/2' }, /short link/], [{ link: 'https://example.com/x' }, /short link/],
    [{ images: ['https://example.com/file/tw-11134207-820lg-mwnya9p7g84110'] }, /images\[0\]/], [{ images: [`${PICTURE}?w=1`] }, /images\[0\]/],
    [{ images: [PICTURE, PICTURE] }, /twice/], [{ images: Array.from({ length: 10 }, (_, i) => `${PICTURE}${i}`) }, /at most 9/],
    [{ display_name: 'x' }, /unknown field/], [{ item_id: '12.34' }, /item_id/], [{ stock: undefined }, /stock/], [{ category: ' ' }, /category/],
    [{ description: `看這裡 ${'a1'.repeat(20)}` }, /32 or more/], [{ observed_at: '2027-12-01T00:00:00+08:00' }, /future/],
  ] as const) assert.match(why(over), reason, JSON.stringify(over));
  const db = memDb();
  const r = await post(db, [row(), row({ item_id: '999999', price: -1 })]);
  assert.ok(!r.ok && /rows\[1\]: price/.test(JSON.stringify(r)));
  assert.equal((await db.all('SELECT * FROM tasks')).length, 0);
});

test('the title or a hashtag must name the work or character', () => {
  assert.equal(why({ work: '假面騎士ｂｕｉｌｄ' }), '', 'width and case do not matter');
  assert.equal(why({ title: '手機殼', description: '現貨 #假面騎士Build' }), '', 'a hashtag is enough');
  assert.equal(why({ title: '萬丈龍我 吊飾', work: undefined, character: '萬丈龍我' }), '');
  assert.match(why({ work: undefined }), /give work or character/);
  assert.match(why({ work: '假面騎士' }), /not only the series/);
  assert.match(why({ title: '手機殼', description: '假面騎士Build 現貨' }), /neither the title nor a hashtag/);
  assert.match(why({ work: '假面騎士W電王' }), /neither the title nor a hashtag/);
});

test('shop, row count and a repeated item are checked; the credential scan still reads the other fields', async () => {
  const db = memDb();
  for (const [p, reason] of [
    [await post(db, [row()], 'iopen'), /shop must be/],
    [await post(db, Array.from({ length: PRODUCT_NEW_MAX_ROWS + 1 }, (_, i) => row({ item_id: String(100000 + i) }))), /at most 10/],
    [await post(db, [row(), row()]), /twice in this task/],
    [await post(db, [row({ description: 'password: hunter2secret' })]), /no_secrets_in_tasks/],
  ] as const) assert.match(JSON.stringify(p), reason);
  assert.equal((await db.all('SELECT * FROM tasks')).length, 0);
});

test('an unclaimed product_new expires after 7 days', async () => {
  const db = memDb();
  await post(db);
  assert.equal(await expireStale(db, new Date(T0.getTime() + 8 * 86_400_000)), 1);
});
