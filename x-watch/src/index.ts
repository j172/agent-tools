import { blocked, book, buildRequest, CALL_USD, freshDay, readPosts, useOf, type DayUse, type Group, type Post } from './core.ts';

export interface Env {
  STATE: { get(key: string): Promise<string | null>; put(key: string, value: string, o?: { expirationTtl?: number }): Promise<void> };
  XAI_API_KEY?: string;
  GROUPS: Group[];
  MODEL: string;
  POSTS_PER_DAY: number;
  USD_PER_DAY: number;
}
interface GroupRun { group: string; from: string; ok: boolean; note: string; posts: Post[]; dropped: number; fetched: number; usd: number; seconds: number }
export interface Run { at: string; groups: GroupRun[]; dayUsd: number; dayPosts: number }

const KEEP = 60 * 60 * 24 * 14;
const json = async <T>(env: Env, key: string): Promise<T | null> => { const v = await env.STATE.get(key); try { return v ? JSON.parse(v) as T : null; } catch { return null; } };

/** One round: every group once, one after the other. The window of a group starts at its own last good run, so a missed round is made up for. */
export async function round(env: Env, now = Date.now(), call: typeof fetch = fetch): Promise<Run> {
  let use = freshDay(await json<DayUse>(env, 'use'), now);
  const groups: GroupRun[] = [];
  for (const g of env.GROUPS) {
    const last = Number(await env.STATE.get(`since:${g.name}`)) || now - 24 * 3600e3;
    const since = Math.max(last, now - 72 * 3600e3);
    const run: GroupRun = { group: g.name, from: new Date(since).toISOString(), ok: false, note: '', posts: [], dropped: 0, fetched: 0, usd: 0, seconds: 0 };
    groups.push(run);
    const stop = !env.XAI_API_KEY ? 'no key stored' : blocked(use, { postsPerDay: env.POSTS_PER_DAY, usdPerDay: env.USD_PER_DAY });
    if (stop) { run.note = stop; continue; }
    const t0 = Date.now();
    let billed = false;
    try {
      const res = await call('https://api.x.ai/v1/responses', {
        method: 'POST', signal: AbortSignal.timeout(240000),
        headers: { 'content-type': 'application/json', authorization: `Bearer ${env.XAI_API_KEY}` },
        body: JSON.stringify(buildRequest(g, since, now, env.MODEL)),
      });
      if (!res.ok) { run.note = `the API answered ${res.status}`; await res.body?.cancel(); }
      else {
        const answer = await res.json();
        const cost = useOf(answer);
        run.usd = cost.usd; run.fetched = cost.fetched;
        book(use, cost.usd, cost.fetched); billed = true;
        const r = readPosts(answer, g, since, now);
        run.posts = r.posts; run.dropped = r.dropped; run.ok = r.readable;
        if (!r.readable) run.note = 'the answer was not the list asked for';
      }
    } catch (e) { run.note = `no answer (${(e as Error).name})`; }
    if (!billed) { run.usd = CALL_USD; book(use, CALL_USD); } // no bill seen (error, timeout): it may still have cost something
    run.seconds = Math.round((Date.now() - t0) / 1000);
    use.failures = run.ok ? 0 : use.failures + 1;
    if (run.ok) await env.STATE.put(`since:${g.name}`, String(now));
    await env.STATE.put('use', JSON.stringify(use));
  }
  const out: Run = { at: new Date(now).toISOString(), groups, dayUsd: Math.round(use.usd * 1e4) / 1e4, dayPosts: use.posts };
  const runs = (await json<Run[]>(env, 'runs')) ?? [];
  await env.STATE.put('runs', JSON.stringify([out, ...runs].slice(0, 28)), { expirationTtl: KEEP });
  return out;
}

/** The files are public: what was spent stays in the store. */
const open = ({ dayUsd: _day, ...run }: Run) => ({ ...run, groups: run.groups.map(({ usd: _usd, ...g }) => g) });

const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body, null, 1), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=60', 'x-robots-tag': 'noindex' } });

export default {
  async scheduled(_event: unknown, env: Env, ctx: { waitUntil(p: Promise<unknown>): void }) { ctx.waitUntil(round(env)); },
  // Read only. It serves what is stored and can never start a paid search.
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (request.method !== 'GET') return reply({ error: 'GET only' }, 405);
    const runs = (await json<Run[]>(env, 'runs')) ?? [];
    if (pathname === '/latest.json') return reply(runs[0] ? open(runs[0]) : { at: null, groups: [], note: 'no run yet' });
    if (pathname === '/runs.json') return reply(runs.map(open));
    return reply({ error: 'not found' }, 404);
  },
};
