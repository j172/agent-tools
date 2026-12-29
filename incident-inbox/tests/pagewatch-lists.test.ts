import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { memDb } from './helpers.ts';
import { PAGES, itemCount, parseEntries, runPageWatch, type Page } from '../src/pagewatch.ts';

// made-up pages with the two list markups
const dan = (id: number, day: string, title: string) => `<li>
  <a class="linkwrap" href="https://example.test/news/${id}/"></a>
  <figure><figcaption><time class="date" datetime="2026-12-${day}">2026. 12. ${day}</time>
  <span class="postttl">${title}</span></figcaption></figure>
</li>`;
const danList = (...items: string[]) => `<ul class="md-li__news">${items.join('')}</ul>`;
const wek = (id: number, day: number, title: string) =>
  `<div class="vk_post vk_post-postType-post card post-${id}"><div class="vk_post_imgOuter"></div><div class="vk_post_body card-body">` +
  `<h5 class="vk_post_title card-title"><a href="/news/${id}/">${title}</a></h5><div class="vk_post_date card-date published">2026年12月${day}日</div></div></div>`;
const PAGE: Page = { url: 'https://example.test/news/', name: '測試頁', site: 'mall', list: 'dandadan', every: true };

test('each markup is read: date, title and link', () => {
  assert.deepEqual(parseEntries(danList(dan(7, '05', 'Staff &amp; cast')), PAGE.url, 'dandadan'), [{ date: '2026.12.05', title: 'Staff & cast', link: 'https://example.test/news/7/' }]);
  const html = `<div class="vk_posts">${wek(3, 5, 'First')}${wek(4, 16, 'Second')}</div>`;
  assert.deepEqual(parseEntries(html, PAGE.url, 'wecker'), [
    { date: '2026.12.5', title: 'First', link: 'https://example.test/news/3/' },
    { date: '2026.12.16', title: 'Second', link: 'https://example.test/news/4/' },
  ]);
  assert.equal(itemCount(html, 'wecker'), 2);
  assert.equal(parseEntries(danList(), PAGE.url, 'dandadan'), null);
  assert.equal(parseEntries(danList(dan(7, '05', 'x')), PAGE.url, 'wecker'), null);
});

test('every new entry is sent once; the first reading only records', async () => {
  const d = memDb();
  await d.run(readFileSync(new URL('../migrations/0002_page_watch.sql', import.meta.url), 'utf8'));
  const told: string[] = [];
  let body = danList(dan(1, '01', 'Release date decided 公開決定'), dan(2, '02', 'Goods'));
  const round = () =>
    runPageWatch({ db: d, fetch: (async () => new Response(body)) as unknown as typeof fetch, now: new Date(), tell: async (m) => { told.push(m); return true; } }, [PAGE]);
  await round();
  assert.equal(told.length, 0);
  body = danList(dan(3, '03', 'A new collaboration'), dan(1, '01', 'Release date decided 公開決定'), dan(2, '02', 'Goods'));
  await round();
  await round();
  assert.equal(told.length, 1);
  assert.match(told[0]!, /A new collaboration/);
  const incidents = await d.all<{ severity: string }>('SELECT severity FROM incidents');
  assert.deepEqual(incidents.map((i) => i.severity), ['normal']);
});

test('the list of pages: the two new ones send every entry, one request each a round', () => {
  assert.equal(PAGES.length, 2);
  assert.deepEqual(PAGES.filter((p) => p.every).map((p) => [new URL(p.url).hostname, p.list]), [['anime-dandadan.com', 'dandadan'], ['wecker-shibuya-nexus.com', 'wecker']]);
});
