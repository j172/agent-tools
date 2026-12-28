import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { memDb } from './helpers.ts';
import { PAGES, matches, parseEntries, runPageWatch, type Page } from '../src/pagewatch.ts';
import { scheduled } from '../src/index.ts';

const PAGE: Page = { url: 'https://example.test/news/', name: '測試頁', site: 'mall' };
const item = (title: string, href = './?article_id=1') => `<li class="p-news__list-item"><a href="${href}"><span class="p-in_year">2026</span><span class="p-in_date">12.29</span><div class="p-in_text">${title}</div></a></li>`;
const page = (body: string) => (async () => new Response(body, { status: 200 })) as unknown as typeof fetch;

test('titles as the film page writes them', () => {
  for (const t of ['劇場版「鬼滅の刃」無限城編 第二章 製作決定', '無限城編 第2章の公開日が決定！', '第２章 2027年公開', '2027年夏公開決定！']) assert.ok(matches(t), t);
  for (const t of [
    '『劇場版「鬼滅の刃」無限城編 第一章 猗窩座再来』 4DX -呼吸強化版(激闘)-2月20日(金)上映決定！',
    '『劇場版「鬼滅の刃」無限城編 第一章 猗窩座再来』、2月15日(日)に「鬼」応援上映の追加開催が決定！',
    '『劇場版「鬼滅の刃」無限城編 第一章 猗窩座再来』ファイナルPV公開！ ラストランに向けた来場御礼入場者特典も公開！',
    '禰󠄀豆子バースデーカードを公開！',
    '7月29日(水)発売Blu-ray&DVD 第3弾CM公開！ 特典情報も更新！',
  ]) assert.ok(!matches(t), t);
});

test('a long title with characters of two units still fits the inbox', async () => {
  const d = memDb();
  await d.run(readFileSync(new URL('../migrations/0002_page_watch.sql', import.meta.url), 'utf8'));
  await runPageWatch({ db: d, fetch: page(item(`第二章 ${'禰󠄀豆子、'.repeat(40)}`)), now: new Date(), tell: null }, [PAGE]);
  const [row] = await d.all<{ summary: string }>('SELECT summary FROM incidents');
  assert.ok(row!.summary.length <= 200);
  assert.match(row!.summary, /第二章/);
});

test('one unreadable item: the others are still read, and it is reported once', async () => {
  const d = memDb();
  await d.run(readFileSync(new URL('../migrations/0002_page_watch.sql', import.meta.url), 'utf8'));
  const body = `${item('第二章 公開日決定', 'http://elsewhere.test/x')}<li class="p-news__list-item">broken</li>`;
  assert.equal(parseEntries(body, PAGE.url)![0]!.link, PAGE.url);
  const told: string[] = [];
  const deps = { db: d, fetch: page(body), now: new Date(), tell: async (m: string) => { told.push(m); return true as const; } };
  await runPageWatch(deps, [PAGE]);
  await runPageWatch(deps, [PAGE]);
  const rows = await d.all<{ ext_id: string }>('SELECT ext_id FROM incidents ORDER BY ext_id');
  assert.deepEqual(rows.map((r) => r.ext_id.split(':')[1]), ['new', 'partial']);
  assert.equal(told.length, 1);
});

test('without its table the watch says so in the inbox', async () => {
  const d = memDb();
  await runPageWatch({ db: d, fetch: page(item('第二章')), now: new Date(), tell: null }, [PAGE]);
  await runPageWatch({ db: d, fetch: page(item('第二章')), now: new Date(), tell: null }, [PAGE]);
  const rows = await d.all<{ ext_id: string }>('SELECT ext_id FROM incidents');
  assert.equal(rows.length, 1);
  assert.match(rows[0]!.ext_id, /^pagewatch:state:/);
});

test('every listed page names its site, and the incident carries it', async () => {
  for (const p of PAGES) assert.ok(p.site === 'mall' || p.site === 'health', p.url);
  for (const site of ['mall', 'health'] as const) {
    const d = memDb();
    await d.run(readFileSync(new URL('../migrations/0002_page_watch.sql', import.meta.url), 'utf8'));
    await runPageWatch({ db: d, fetch: page(item('第二章')), now: new Date(), tell: null }, [{ ...PAGE, site }]);
    const rows = await d.all<{ site: string }>('SELECT site FROM incidents');
    assert.deepEqual(rows.map((r) => r.site), [site]);
  }
});

/** A D1 look-alike that records the SQL the Worker runs. */
function d1() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(readFileSync(new URL('../migrations/0001_init.sql', import.meta.url), 'utf8'));
  const ran: string[] = [];
  return {
    ran,
    prepare(sql: string) {
      ran.push(sql);
      return {
        bind: (...p: unknown[]) => ({
          all: async () => ({ results: sqlite.prepare(sql).all(...(p as never[])) as unknown[] }),
          run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...(p as never[])).changes) } }),
        }),
      };
    },
  };
}

test('the schedule: off, nothing is fetched and the purge runs; on, the purge stays once a day', async () => {
  const purged = (sql: string[]) => sql.some((s) => s.startsWith('DELETE FROM incidents'));
  for (const [flag, hour, fetched, purge] of [[undefined, 5, false, true], ['on', 5, true, false], ['on', 19, true, true]] as const) {
    const db = d1();
    let asked = 0;
    const count = (async () => {
      asked += 1;
      return new Response('', { status: 500 });
    }) as unknown as typeof fetch;
    // the table is missing here: the round must not throw
    await scheduled({ DB: db, PAGE_WATCH: flag }, new Date(Date.UTC(2026, 11, 29, hour)), count);
    assert.equal(purged(db.ran), purge, `${flag} ${hour}`);
    // without the table no page is asked, but the round was tried
    assert.equal(db.ran.some((s) => s.includes('page_watch')), fetched, `${flag} ${hour}`);
    assert.equal(asked, 0);
  }
});
