// mall-clock: ONE cron trigger (*/5) for the site uptime check (MALL-UPTIME-ALERT-01) and the mall Telegram digest dispatch (TGDIGEST-SCHED-01).
import { SITES, type SiteState, digestModeAt, dispatchDigest, runUptime } from './core.ts';

export interface Env {
  STATE: { get(key: string, type: 'json'): Promise<unknown>; put(key: string, value: string): Promise<void> };
  GITHUB_DISPATCH_TOKEN?: string;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_CHAT_ID?: string;
  UPTIME_ENABLED?: string; // the uptime check runs only when this is 'on' (off by default: the digest can go live on its own)
  UPTIME_TEST_URL?: string; // test mode: probe only this URL (used once to prove one alert and one recovery line)
}

export async function sendTelegram(env: Env, text: string, fetchImpl: typeof fetch): Promise<boolean> {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) return false;
  try {
    const res = await fetchImpl(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text, disable_web_page_preview: true }),
      signal: AbortSignal.timeout(10_000),
    });
    return res.ok;
  } catch {
    return false; // the URL holds the token: never log the error
  }
}

export async function tick(scheduledTime: number, env: Env, fetchImpl: typeof fetch = fetch, sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))): Promise<void> {
  const now = new Date(scheduledTime);
  const log = (line: string) => console.log(line);
  const sites = env.UPTIME_TEST_URL ? [{ name: 'test-site', url: env.UPTIME_TEST_URL }] : SITES;
  const jobs: Array<Promise<unknown>> = [];
  if (env.UPTIME_ENABLED === 'on') jobs.push(
    runUptime(sites, now, {
      fetch: fetchImpl,
      load: async (key) => (await env.STATE.get(key, 'json')) as SiteState | null,
      save: (key, state) => env.STATE.put(key, JSON.stringify(state)),
      notify: (text) => sendTelegram(env, text, fetchImpl),
      log,
    }),
  );
  const mode = digestModeAt(now);
  if (mode) {
    if (env.GITHUB_DISPATCH_TOKEN) jobs.push(dispatchDigest(mode, { token: env.GITHUB_DISPATCH_TOKEN, fetch: fetchImpl, sleep, log }));
    else log(`[mall-clock] dispatch mode=${mode} skipped: GITHUB_DISPATCH_TOKEN is not set`);
  }
  await Promise.all(jobs);
}

export default {
  async scheduled(controller: { scheduledTime: number }, env: Env): Promise<void> {
    await tick(controller.scheduledTime, env);
  },
};
