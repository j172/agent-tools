// TGDIGEST-SCHED-01 (Q2096): start mall's Telegram digest workflow on time. GitHub's own schedule drifts by hours; a Cloudflare cron does not depend on the owner's PC.
export const DISPATCH_URL = 'https://api.github.com/repos/j172/mall/actions/workflows/tg-daily-digest.yml/dispatches';
/** Cron (UTC) -> digest mode. Taiwan 08:25 and 20:25 send new big news, 19:17 sends the daily digest. Keep wrangler's triggers.crons equal to these keys. */
export const MODES: Record<string, 'instant' | 'digest'> = { '25 0,12 * * *': 'instant', '17 11 * * *': 'digest' };
export const RETRY_AFTER_MS = 60_000;

export type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ status: number }>;

/** One dispatch, and ONE retry after 60 s on a 5xx answer. Returns the single log line; the token is never part of it. */
export async function dispatch(cron: string, token: string | undefined, fetchFn: Fetch, sleep: (ms: number) => Promise<unknown>): Promise<{ ok: boolean; line: string }> {
  const mode = MODES[cron];
  if (!mode) return { ok: false, line: `mall-clock: unknown cron "${cron}", nothing sent` };
  if (!token) return { ok: false, line: `mall-clock: GITHUB_DISPATCH_TOKEN is not set, ${mode} not started` };
  const send = () =>
    fetchFn(DISPATCH_URL, {
      method: 'POST',
      // GitHub refuses a request without a User-Agent.
      headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'User-Agent': 'mall-clock', 'X-GitHub-Api-Version': '2022-11-28' },
      body: JSON.stringify({ ref: 'main', inputs: { mode } }),
    });
  let res = await send();
  let tries = 1;
  if (res.status >= 500) {
    await sleep(RETRY_AFTER_MS);
    res = await send();
    tries = 2;
  }
  const ok = res.status >= 200 && res.status < 300;
  return { ok, line: `mall-clock: ${mode} ${ok ? 'started' : 'NOT started'} (HTTP ${res.status}, ${tries} ${tries === 1 ? 'try' : 'tries'})` };
}
