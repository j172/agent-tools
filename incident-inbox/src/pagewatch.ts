// PAGE-WATCH: hourly look at official news pages that nothing else reads. A new entry that names a release goes to the incident
// inbox and, once, to the owner with the official link. Nothing is published. The logic takes fetch, database and sender as
// arguments, so it can run on another host.
import { postIncident } from './core.ts';
import type { Db } from './db.ts';

export interface Page {
  url: string;
  name: string;
}
/** The list of pages: one line each. Before adding a line, pass the host check on the PC, and check the page has the same list markup. */
export const PAGES: readonly Page[] = [{ url: 'https://kimetsu.com/anime/mugenjyohen_movie/news/', name: '鬼滅之刃 無限城篇 官方消息' }];

export const UA = 'data-research-bot/1.0';
const TIMEOUT_MS = 20_000;
const MAX_PAGE_CHARS = 2_000_000;
const PAUSE_MS = 2_000;
/** A page that fails this many hours in a row is reported; one bad answer is not. */
export const FAILS_BEFORE_ALERT = 3;
const MAX_SEEN = 300;

export interface Entry {
  date: string;
  title: string;
  link: string;
}

/** A second chapter, or an announced release date. */
const MATCH = /第二章|公開日|公開決定|上映決定|\d{1,2}月\d{1,2}日[^。！]{0,14}(公開|上映)/;
export const matches = (title: string): boolean => MATCH.test(title);

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ' };
const text = (html: string): string =>
  html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, e: string) => ENTITIES[e]!)
    .replace(/\s+/g, ' ')
    .trim();
const field = (item: string, cls: string): string => text(new RegExp(`class="${cls}"[^>]*>([\\s\\S]*?)</`).exec(item)?.[1] ?? '');

/** The entries of the news list; null when the list is not there, is empty, or an item cannot be read whole (changed layout). */
export function parseEntries(html: string, pageUrl: string): Entry[] | null {
  const items = html.split(/<li\b[^>]*class="p-news__list-item"/).slice(1);
  if (!items.length) return null;
  const out: Entry[] = [];
  for (const raw of items) {
    const item = raw.split('</li>')[0]!;
    const year = field(item, 'p-in_year');
    const day = field(item, 'p-in_date');
    const title = field(item, 'p-in_text');
    const href = /href="([^"]*)"/.exec(item)?.[1];
    if (!/^\d{4}$/.test(year) || !/^\d{1,2}\.\d{1,2}$/.test(day) || !title || !href || !URL.canParse(href, pageUrl)) return null;
    const link = new URL(href, pageUrl);
    if (link.protocol !== 'https:') return null;
    out.push({ date: `${year}.${day}`, title, link: link.href });
  }
  return out;
}

interface State {
  seen: string[];
  /** matching entries the owner has not been told yet */
  pending: Entry[];
  /** true after a refusal: the page is not asked again until someone clears the row */
  stopped?: boolean;
  fails?: number;
  /** alerts already raised, so each is raised once */
  alerted?: string[];
}

export interface Deps {
  db: Db;
  fetch: typeof fetch;
  now: Date;
  /** Sends one message to the owner. null: no sender is set up. false: refused, try again. 'unknown': may have arrived, not sent again. */
  tell: ((message: string) => Promise<boolean | 'unknown'>) | null;
  sleep?: (ms: number) => Promise<void>;
  log?: (line: string) => void;
}

const keyOf = (e: Entry): string => `${e.date}|${e.title}`;
const hash = (s: string): string => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i += 1) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
  return h.toString(36);
};
const cut = (s: string, n: number): string => ([...s].length <= n ? s : `${[...s].slice(0, n - 1).join('')}…`);

async function report(d: Deps, id: string, severity: 'urgent' | 'normal', summary: string, fallback: string): Promise<boolean> {
  const at = d.now.toISOString();
  const body = { site: 'mall', kind: 'stale', severity, id, consecutive: 1, firstFailedAt: at, lastSeen: at };
  let r = await postIncident(d.db, 'mall', { ...body, summary: cut(summary, 200) }, d.now);
  // a title or address that looks like a credential is refused by the inbox: say it without them
  if (!r.ok && r.error === 'credential_like_text') r = await postIncident(d.db, 'mall', { ...body, summary: fallback }, d.now);
  if (!r.ok) d.log?.(`[page-watch] incident not written: ${r.error}`);
  return r.ok;
}

async function load(db: Db, url: string): Promise<State> {
  const [row] = await db.all<{ state: string }>('SELECT state FROM page_watch WHERE url = ?', [url]);
  return row ? (JSON.parse(row.state) as State) : { seen: [], pending: [] };
}
const save = (db: Db, url: string, state: State, now: Date) =>
  db.run('INSERT INTO page_watch (url, state, updated_at) VALUES (?,?,?) ON CONFLICT(url) DO UPDATE SET state = excluded.state, updated_at = excluded.updated_at', [url, JSON.stringify(state), now.toISOString()]);

/** One alert per page and kind; written again next hour only if the inbox did not take it. */
async function alertOnce(d: Deps, page: Page, state: State, kind: string, what: string): Promise<void> {
  if (state.alerted?.includes(kind)) return;
  const id = `pagewatch:${kind}:${hash(page.url)}`;
  if (await report(d, id, 'normal', `PAGE-WATCH ${what}: ${page.url}`, `PAGE-WATCH ${what} (page ${hash(page.url)})`)) state.alerted = [...(state.alerted ?? []), kind];
}

async function watch(d: Deps, page: Page, state: State): Promise<void> {
  if (state.stopped) return;
  let status = 0;
  let html = '';
  try {
    const res = await d.fetch(page.url, { headers: { 'user-agent': UA }, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
    status = res.status;
    if (res.ok) html = (await res.text()).slice(0, MAX_PAGE_CHARS);
  } catch {
    status = 0;
  }
  if (status === 403 || status === 429) {
    state.stopped = true;
    await alertOnce(d, page, state, 'refused', `the site refused us (${status}), the page is no longer asked`);
    return;
  }
  if (status !== 200) {
    state.fails = (state.fails ?? 0) + 1;
    if (state.fails >= FAILS_BEFORE_ALERT) await alertOnce(d, page, state, 'unread', `not readable ${state.fails} times in a row (HTTP ${status || 'no answer'})`);
    return;
  }
  state.fails = 0;
  const entries = parseEntries(html, page.url);
  if (!entries) {
    await alertOnce(d, page, state, 'layout', 'the list is empty or its layout changed');
    return;
  }
  // readable again: a later fault is news again
  state.alerted = (state.alerted ?? []).filter((k) => k === 'refused');
  for (const e of entries) {
    const key = keyOf(e);
    if (state.seen.includes(key)) continue;
    if (matches(e.title)) {
      const written = await report(d, `pagewatch:new:${hash(page.url)}:${hash(key)}`, 'urgent', `PAGE-WATCH new: ${e.date} ${e.title} ${e.link}`, `PAGE-WATCH new matching entry dated ${e.date} (page ${hash(page.url)})`);
      if (!written) continue;
      state.pending.push(e);
    }
    state.seen.push(key);
  }
  state.seen = state.seen.slice(-MAX_SEEN);
}

async function tellOwner(d: Deps, page: Page, state: State): Promise<void> {
  if (!d.tell) return;
  while (state.pending.length) {
    const e = state.pending[0]!;
    const sent = await d.tell(`【官方頁面有新消息】${page.name}\n${e.date} ${e.title}\n${e.link}\n（只是通知，網站沒有自動發布任何內容。）`);
    if (sent === false) return;
    state.pending.shift();
    await save(d.db, page.url, state, d.now);
  }
}

/** One round over the list, one page after another. A fault on one page does not stop the next. */
export async function runPageWatch(d: Deps, pages: readonly Page[] = PAGES): Promise<void> {
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (const [i, page] of pages.entries()) {
    try {
      if (i) await sleep(PAUSE_MS);
      const state = await load(d.db, page.url);
      await watch(d, page, state);
      // the state is saved before the message goes out, so an entry is never found twice
      await save(d.db, page.url, state, d.now);
      await tellOwner(d, page, state);
    } catch {
      d.log?.(`[page-watch] failed for ${hash(page.url)}`);
    }
  }
}

/** Telegram, when both keys are stored; null otherwise. The address holds the token: no error text is ever logged. */
export function telegramTell(token: string | undefined, chatId: string | undefined, fetchImpl: typeof fetch): Deps['tell'] {
  if (!token || !chatId) return null;
  return async (message) => {
    try {
      const res = await fetchImpl(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text: message, disable_web_page_preview: true }),
        signal: AbortSignal.timeout(10_000),
      });
      return res.ok;
    } catch {
      return 'unknown';
    }
  };
}
