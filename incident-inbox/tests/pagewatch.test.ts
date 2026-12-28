import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { memDb } from './helpers.ts';
import { FAILS_BEFORE_ALERT, matches, parseEntries, runPageWatch, telegramTell, type Deps, type Page } from '../src/pagewatch.ts';

const PAGE: Page = { url: 'https://example.test/news/', name: '測試頁', site: 'mall' };
const item = (date: string, title: string, id = 1) => `<li class="p-news__list-item">
  <a href="./?article_id=${id}" class="p-news__list-item-inner"><div class="p-news__list-date"><span class="p-in_year">2026</span><span class="p-in_date">${date}</span></div>
  <div class="p-news__list-detail"><div class="p-in_text">
    ${title}
  </div></div></a></li>`;
const list = (...items: string[]) => `<html><ul class="p-news__list">${items.join('')}</ul></html>`;
const PLAIN = item('12.28', 'バースデーカードを公開！', 1);
const SECOND = item('12.29', '第二章の公開日が決定！', 2);

async function db() {
  const d = memDb();
  await d.run(readFileSync(new URL('../migrations/0002_page_watch.sql', import.meta.url), 'utf8'));
  return d;
}

function rig(d: Awaited<ReturnType<typeof db>>) {
  const answers: Array<{ status: number; body?: string } | 'error'> = [];
  const asked: string[] = [];
  const told: string[] = [];
  let tell: boolean | 'unknown' | null = true;
  let hour = 0;
  return {
    asked,
    told,
    setTell: (v: boolean | 'unknown' | null) => { tell = v; },
    async round(answer: { status: number; body?: string } | 'error') {
      answers.push(answer);
      const deps: Deps = {
        db: d,
        now: new Date(Date.UTC(2026, 11, 29, hour++)),
        sleep: async () => {},
        fetch: (async (url: string, init: { headers: Record<string, string> }) => {
          asked.push(`${url} ${init.headers['user-agent']}`);
          const a = answers.shift()!;
          if (a === 'error') throw new Error('network');
          return new Response(a.body ?? '', { status: a.status });
        }) as unknown as typeof fetch,
        tell: tell === null ? null : async (m) => { if (tell === true) told.push(m); return tell as boolean | 'unknown'; },
      };
      await runPageWatch(deps, [PAGE]);
    },
    incidents: () => d.all<{ ext_id: string; severity: string; summary: string }>('SELECT ext_id, severity, summary FROM incidents ORDER BY id'),
  };
}

test('the list is read: date, title and the official link', () => {
  assert.deepEqual(parseEntries(list(PLAIN), PAGE.url), [{ date: '2026.12.28', title: 'バースデーカードを公開！', link: 'https://example.test/news/?article_id=1' }]);
});

test('what counts as a release', () => {
  for (const t of ['第二章の製作決定', '公開日決定！', '公開決定', '2027年7月18日(金)公開']) assert.ok(matches(t), t);
  for (const t of ['バースデーカードを公開！', '12月15日(火)19時より配信決定！', 'コラボが決定！']) assert.ok(!matches(t), t);
});

test('a new matching entry: one urgent incident and one message with the link, once', async () => {
  const r = rig(await db());
  await r.round({ status: 200, body: list(PLAIN) });
  assert.deepEqual(await r.incidents(), []);
  await r.round({ status: 200, body: list(SECOND, PLAIN) });
  await r.round({ status: 200, body: list(SECOND, PLAIN) });
  const all = await r.incidents();
  assert.equal(all.length, 1);
  assert.equal(all[0]!.severity, 'urgent');
  assert.match(all[0]!.summary, /第二章.*article_id=2/);
  assert.equal(r.told.length, 1);
  assert.match(r.told[0]!, /https:\/\/example\.test\/news\/\?article_id=2/);
  assert.equal(r.asked[0], `${PAGE.url} data-research-bot/1.0`);
});

test('unchanged page: nothing is written and nothing is sent', async () => {
  const r = rig(await db());
  await r.round({ status: 200, body: list(PLAIN) });
  await r.round({ status: 200, body: list(PLAIN) });
  assert.deepEqual(await r.incidents(), []);
  assert.equal(r.told.length, 0);
});

test('an empty list and a changed layout raise one alert, never silence', async () => {
  for (const body of [list(), '<html>new design</html>', list('<li class="p-news__list-item"><a href="./x">no date</a></li>')]) {
    const r = rig(await db());
    await r.round({ status: 200, body });
    await r.round({ status: 200, body });
    const all = await r.incidents();
    assert.equal(all.length, 1, body);
    assert.match(all[0]!.ext_id, /^pagewatch:layout:/);
  }
});

test('a refusal raises one alert and the page is not asked again', async () => {
  for (const status of [403, 429]) {
    const r = rig(await db());
    await r.round({ status });
    await r.round({ status: 200, body: list(SECOND) });
    assert.equal(r.asked.length, 1);
    const all = await r.incidents();
    assert.equal(all.length, 1);
    assert.match(all[0]!.ext_id, /^pagewatch:refused:/);
  }
});

test('an unreadable page is reported after some hours, once', async () => {
  const r = rig(await db());
  for (let i = 0; i < FAILS_BEFORE_ALERT - 1; i += 1) await r.round('error');
  assert.deepEqual(await r.incidents(), []);
  await r.round({ status: 500 });
  await r.round({ status: 301 });
  assert.equal((await r.incidents()).length, 1);
});

test('a refused message is tried again; an unanswered one is not; without keys it waits', async () => {
  const r = rig(await db());
  r.setTell(null);
  await r.round({ status: 200, body: list(SECOND) });
  assert.equal((await r.incidents()).length, 1);
  r.setTell(false);
  await r.round({ status: 200, body: list(SECOND) });
  r.setTell(true);
  await r.round({ status: 200, body: list(PLAIN) });
  await r.round({ status: 200, body: list(PLAIN) });
  assert.equal(r.told.length, 1);

  const u = rig(await db());
  u.setTell('unknown');
  await u.round({ status: 200, body: list(SECOND) });
  u.setTell(true);
  await u.round({ status: 200, body: list(SECOND) });
  assert.equal(u.told.length, 0);
});

test('a title that looks like a credential is still reported', async () => {
  const r = rig(await db());
  await r.round({ status: 200, body: list(item('12.29', `第二章 ${'A'.repeat(40)}`, 3)) });
  assert.match((await r.incidents())[0]!.summary, /^PAGE-WATCH new matching entry/);
});

test('no keys, no sender', () => {
  assert.equal(telegramTell(undefined, '1', fetch), null);
  assert.equal(telegramTell('t', undefined, fetch), null);
});
