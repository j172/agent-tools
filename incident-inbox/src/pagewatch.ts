// PAGE-WATCH: hourly look at official news pages that nothing else reads. A new entry that names a release goes to the incident
// inbox and, once, to the owner with the official link. Nothing is published. The logic takes fetch, database and sender as
// arguments, so it can run on another host.
import type { Site } from './auth.ts';
import { postIncident } from './core.ts';
import type { Db } from './db.ts';

export interface Page {
  url: string;
  name: string;
  /** The site that owns the page: its incidents are written for that site. */
  site: Site;
  /** Which list markup the page has; default kimetsu. */
  list?: keyof typeof LISTS;
  every?: boolean;
}
/** The list of pages: one line each. A new list markup needs its own reader in LISTS. every: send all new entries, not only release ones. */
export const PAGES: readonly Page[] = [
  { url: 'https://anime-dandadan.com/news/', name: 'ダンダダン 官方消息', site: 'mall', list: 'dandadan', every: true },
  { url: 'https://wecker-shibuya-nexus.com/news/', name: '時空警察ヴェッカー シブヤネクサス 官方消息', site: 'mall', list: 'wecker', every: true },
];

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

/** A second chapter, however its number is written; or an announced release date that is not about the first chapter (screenings of it are many). */
const SECOND = /第\s*[二2２]章/;
const RELEASE = /公開日|公開決定|公開時期|公開が決定|\d{4}年[^。！]{0,14}公開|\d{1,2}月\d{1,2}日[^。！]{0,14}公開/;
export const matches = (title: string): boolean => SECOND.test(title) || (!/第\s*[一1１]章/.test(title) && RELEASE.test(title));

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ' };
const text = (html: string): string =>
  html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, e: string) => ENTITIES[e]!)
    .replace(/\s+/g, ' ')
    .trim();
const field = (item: string, cls: string): string => text(new RegExp(`class="${cls}"[^>]*>([\\s\\S]*?)</`).exec(item)?.[1] ?? '');

/** One list markup: how the page is cut into items, and what one item says (date as YYYY.M.D, '' when it cannot be read). */
interface List {
  items: (html: string) => string[];
  read: (item: string) => { date: string; title: string; href: string | undefined };
}
const hrefOf = (html: string): string | undefined => /href="([^"]*)"/.exec(html)?.[1];
const dayOf = (m: RegExpExecArray | null): string => (m ? `${m[1]}.${m[2]}.${m[3]}` : '');
export const LISTS: Record<'kimetsu' | 'dandadan' | 'wecker', List> = {
  kimetsu: {
    items: (html) => html.split(/<li\b[^>]*class="p-news__list-item"/).slice(1),
    read: (raw) => {
      const item = raw.split('</li>')[0]!;
      const year = field(item, 'p-in_year');
      const day = field(item, 'p-in_date');
      const date = /^\d{4}$/.test(year) && /^\d{1,2}\.\d{1,2}$/.test(day) ? `${year}.${day}` : '';
      return { date, title: field(item, 'p-in_text'), href: hrefOf(item) };
    },
  },
  dandadan: {
    items: (html) => html.split(/<a\b(?=[^>]*class="linkwrap")/).slice(1),
    read: (raw) => {
      const item = raw.split('</li>')[0]!;
      return { date: dayOf(/<time\b[^>]*datetime="(\d{4})-(\d{2})-(\d{2})"/.exec(item)), title: field(item, 'postttl'), href: hrefOf(item) };
    },
  },
  wecker: {
    items: (html) => html.split(/<div\b[^>]*class="vk_post /).slice(1),
    read: (item) => {
      const heading = /class="vk_post_title[^"]*">([\s\S]*?)<\/h\d>/.exec(item)?.[1] ?? '';
      return { date: dayOf(/class="vk_post_date[^"]*">\s*(\d{4})年(\d{1,2})月(\d{1,2})日/.exec(item)), title: text(heading), href: hrefOf(heading) };
    },
  },
};

/** How many items the list has, readable or not. */
export const itemCount = (html: string, list: keyof typeof LISTS = 'kimetsu'): number => LISTS[list].items(html).length;

/** The readable entries of the news list; null when none can be read (no list, empty, or a changed layout). */
export function parseEntries(html: string, pageUrl: string, list: keyof typeof LISTS = 'kimetsu'): Entry[] | null {
  const out: Entry[] = [];
  for (const raw of LISTS[list].items(html)) {
    const { date, title, href } = LISTS[list].read(raw);
    if (!date || !title) continue;
    // an entry with a date and a title counts even when its link is odd: the list's own address is sent then
    const link = href && URL.canParse(href, pageUrl) ? new URL(href, pageUrl) : null;
    out.push({ date, title, link: link?.protocol === 'https:' ? link.href : pageUrl });
  }
  return out.length ? out : null;
}

interface State {
  seen: string[];
  /** matching entries the owner has not been told yet */
  pending: Entry[];
  /** matching entries the inbox has not taken yet */
  unwritten?: Entry[];
  /** the refusal's status: the page is then not asked again until someone clears the row */
  stopped?: number;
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
// the inbox counts UTF-16 units; whole characters are dropped until it fits
const cut = (s: string, n: number): string => {
  if (s.length <= n) return s;
  const chars = [...s];
  while (chars.join('').length > n - 1) chars.pop();
  return `${chars.join('')}…`;
};

async function report(d: Deps, page: Page, id: string, severity: 'urgent' | 'normal', summary: string, fallback: string): Promise<boolean> {
  const at = d.now.toISOString();
  const body = { site: page.site, kind: 'stale', severity, id, consecutive: 1, firstFailedAt: at, lastSeen: at };
  let r = await postIncident(d.db, page.site, { ...body, summary: cut(summary, 200) }, d.now);
  // a title or address the inbox refuses (looks like a credential, too long): say it without them
  if (!r.ok) r = await postIncident(d.db, page.site, { ...body, summary: fallback }, d.now);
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
  if (await report(d, page, id, 'normal',`PAGE-WATCH ${what}: ${page.url}`, `PAGE-WATCH ${what} (page ${hash(page.url)})`)) state.alerted = [...(state.alerted ?? []), kind];
}

const refused = (d: Deps, page: Page, state: State) => alertOnce(d, page, state, 'refused', `the site refused us (${state.stopped}), the page is no longer asked`);

async function writeEntries(d: Deps, page: Page, state: State): Promise<void> {
  const left: Entry[] = [];
  for (const e of state.unwritten ?? []) {
    const written = await report(d, page, `pagewatch:new:${hash(page.url)}:${hash(keyOf(e))}`, page.every ? 'normal' : 'urgent', `PAGE-WATCH new: ${e.date} ${e.title} ${e.link}`, `PAGE-WATCH new matching entry dated ${e.date} (page ${hash(page.url)})`);
    if (!written) left.push(e);
  }
  state.unwritten = left;
}

/** true: the page gave no answer at all, long enough to be told. The round tells it, so several such pages make one line. */
async function watch(d: Deps, page: Page, state: State): Promise<boolean | void> {
  // refused: only the alert is retried, never the page
  if (state.stopped) return refused(d, page, state);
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
    state.stopped = status;
    return refused(d, page, state);
  }
  if (status !== 200) {
    state.fails = (state.fails ?? 0) + 1;
    if (state.fails >= FAILS_BEFORE_ALERT && !status) return true;
    if (state.fails >= FAILS_BEFORE_ALERT) await alertOnce(d, page, state, 'unread', `not readable ${state.fails} times in a row (HTTP ${status})`);
    return;
  }
  state.fails = 0;
  const entries = parseEntries(html, page.url, page.list);
  if (!entries) {
    await alertOnce(d, page, state, 'layout', 'the list is empty or its layout changed');
    return;
  }
  // readable again: a later fault is news again
  const partial = entries.length < itemCount(html, page.list);
  state.alerted = (state.alerted ?? []).filter((k) => k === 'refused' || (partial && k === 'partial'));
  if (partial) await alertOnce(d, page, state, 'partial', 'some items of the list cannot be read');
  // a page that sends every entry only records what it holds on the first reading
  const first = !!page.every && !state.seen.length;
  for (const e of entries) {
    const key = keyOf(e);
    if (state.seen.includes(key)) continue;
    if (!first && (page.every || matches(e.title))) {
      state.pending.push(e);
      state.unwritten = [...(state.unwritten ?? []), e];
    }
    state.seen.push(key);
  }
  state.seen = state.seen.slice(-MAX_SEEN);
}

const noAnswer = (state: State) => `not readable ${state.fails} times in a row (HTTP no answer)`;

/** One line for all pages of a site that give no answer, told once; one such page is told by itself. */
async function tellNoAnswer(d: Deps, silent: Array<{ page: Page; state: State }>): Promise<void> {
  for (const site of new Set(silent.map((s) => s.page.site))) {
    const group = silent.filter((s) => s.page.site === site);
    const [first] = group;
    if (group.length === 1) {
      await alertOnce(d, first!.page, first!.state, 'unread', noAnswer(first!.state));
    } else if (group.some((s) => !s.state.alerted?.includes('noanswer'))) {
      const ids = group.map((s) => hash(s.page.url));
      const hosts = group.map((s) => new URL(s.page.url).hostname).join(', ');
      const what = `PAGE-WATCH ${group.length} pages: no answer`;
      if (!(await report(d, first!.page, `pagewatch:noanswer:${hash(ids.join(','))}`, 'normal', `${what}: ${hosts}`, `${what} (pages ${ids.join(' ')})`))) continue;
      for (const s of group) s.state.alerted = [...new Set([...(s.state.alerted ?? []), 'noanswer'])];
    } else continue;
    for (const s of group) await save(d.db, s.page.url, s.state, d.now);
  }
}

async function tellOwner(d: Deps, page: Page, state: State): Promise<void> {
  if (!d.tell) return;
  while (state.pending.length) {
    // taken off and saved before sending, so a broken round never sends it twice; put back only on a clear refusal
    const e = state.pending.shift()!;
    await save(d.db, page.url, state, d.now);
    const sent = await d.tell(`【官方頁面有新消息】${page.name}\n${e.date} ${e.title}\n${e.link}\n（只是通知，網站沒有自動發布任何內容。）`);
    if (sent === false) {
      state.pending.unshift(e);
      await save(d.db, page.url, state, d.now);
      return;
    }
  }
}

/** One round over the list, one page after another. A fault on one page does not stop the next. */
export async function runPageWatch(d: Deps, pages: readonly Page[] = PAGES): Promise<void> {
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const silent: Array<{ page: Page; state: State }> = [];
  for (const [i, page] of pages.entries()) {
    try {
      if (i) await sleep(PAUSE_MS);
      const state = await load(d.db, page.url);
      if (await watch(d, page, state)) silent.push({ page, state });
      await writeEntries(d, page, state);
      // the state is saved before the message goes out, so an entry is never found twice
      await save(d.db, page.url, state, d.now);
      await tellOwner(d, page, state);
    } catch {
      d.log?.(`[page-watch] failed for ${hash(page.url)}`);
      // never silence: a missing table or unreadable state becomes one incident (the same id every hour)
      await report(d, page, `pagewatch:state:${hash(page.url)}`, 'normal', `PAGE-WATCH cannot run (table or state): ${page.url}`, `PAGE-WATCH cannot run (page ${hash(page.url)})`).catch(() => false);
    }
  }
  await tellNoAnswer(d, silent).catch(() => d.log?.('[page-watch] no-answer line not written'));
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
