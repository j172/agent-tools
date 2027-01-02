import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { memDb } from './helpers.ts';
import { FAILS_BEFORE_ALERT, runPageWatch, type Page } from '../src/pagewatch.ts';

const A: Page = { url: 'https://a.example.test/news/', name: 'A', site: 'mall' };
const B: Page = { url: 'https://b.example.test/news/', name: 'B', site: 'mall' };
const OK = '<ul><li class="p-news__list-item"><a href="./?article_id=1"><span class="p-in_year">2026</span><span class="p-in_date">12.28</span><div class="p-in_text">x</div></a></li></ul>';

async function rig() {
  const db = memDb();
  await db.run(readFileSync(new URL('../migrations/0002_page_watch.sql', import.meta.url), 'utf8'));
  let hour = 0;
  return {
    /** one hourly round; a page listed in `up` answers, the others give no answer */
    round: (up: Page[] = []) => runPageWatch({
      db,
      now: new Date(Date.UTC(2027, 0, 2, hour++)),
      sleep: async () => {},
      tell: null,
      fetch: (async (url: string) => {
        if (!up.some((p) => p.url === url)) throw new Error('network');
        return new Response(OK, { status: 200 });
      }) as unknown as typeof fetch,
    }, [A, B]),
    lines: () => db.all<{ ext_id: string; summary: string }>('SELECT ext_id, summary FROM incidents ORDER BY id'),
  };
}

test('two pages that give no answer make one line, once', async () => {
  const r = await rig();
  for (let i = 0; i < FAILS_BEFORE_ALERT + 3; i += 1) await r.round();
  const all = await r.lines();
  assert.equal(all.length, 1);
  assert.match(all[0]!.summary, /^PAGE-WATCH 2 pages: no answer: a\.example\.test, b\.example\.test$/);
});

test('one silent page is told by itself', async () => {
  const r = await rig();
  for (let i = 0; i < FAILS_BEFORE_ALERT; i += 1) await r.round([B]);
  const all = await r.lines();
  assert.equal(all.length, 1);
  assert.match(all[0]!.ext_id, /^pagewatch:unread:/);
  assert.match(all[0]!.summary, /HTTP no answer.*a\.example\.test/);
});
