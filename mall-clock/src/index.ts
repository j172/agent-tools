// mall-clock: ONE cron trigger (*/5) for the site uptime check (MALL-UPTIME-ALERT-01) and the mall Telegram digest dispatch (TGDIGEST-SCHED-01).
import { type Delivery, type Outages, alertOncePerDay, digestModeAt, dispatchDigest, runUptime } from './core.ts';

export interface Env {
  STATE: { get(key: string, type: 'json'): Promise<unknown>; put(key: string, value: string): Promise<void> };
  GITHUB_DISPATCH_TOKEN?: string;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_CHAT_ID?: string;
  UPTIMEROBOT_API_KEY?: string; // read-only key; the uptime relay is off until it is set
}

export async function sendTelegram(env: Env, text: string, fetchImpl: typeof fetch): Promise<Delivery> {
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
    return 'unknown'; // no answer: it may have arrived. The URL holds the token: never log the error
  }
}

export async function tick(scheduledTime: number, env: Env, fetchImpl: typeof fetch = fetch, sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))): Promise<void> {
  const now = new Date(scheduledTime);
  const log = (line: string) => console.log(line);
  const jobs: Array<Promise<unknown>> = [];
  const alert = (kind: string, text: string) =>
    alertOncePerDay(kind, text, now, {
      load: async () => (await env.STATE.get(`alerted:${kind}`, 'json')) as string | null,
      save: (day) => env.STATE.put(`alerted:${kind}`, JSON.stringify(day)),
      notify: (t) => sendTelegram(env, t, fetchImpl),
      log,
      sleep,
    });
  // the relay needs its own key and both Telegram keys: without a way to tell the owner it does not even read the monitors
  if (env.UPTIMEROBOT_API_KEY && env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) {
    jobs.push(
      runUptime(now, {
        key: env.UPTIMEROBOT_API_KEY,
        fetch: fetchImpl,
        load: async () => (await env.STATE.get('uptime:outages', 'json')) as Outages | null,
        save: (outages) => env.STATE.put('uptime:outages', JSON.stringify(outages)),
        notify: (text) => sendTelegram(env, text, fetchImpl),
        log,
        sleep,
        denied: (status) => alert('uptimerobot', `⚠️ mall-clock：UptimeRobot 拒絕讀取金鑰（${status}），網站中斷目前不會通知。`),
      }).catch(() => log('[mall-clock] uptime relay errored')), // never blocks the digest
    );
  }
  const mode = digestModeAt(now);
  if (mode) {
    if (env.GITHUB_DISPATCH_TOKEN) jobs.push(
      dispatchDigest(mode, { token: env.GITHUB_DISPATCH_TOKEN, fetch: fetchImpl, sleep, log }).then((ok) =>
        ok ? undefined : alert('digest', '⚠️ mall-clock：無法啟動 mall 的 Telegram 摘要（GitHub 呼叫失敗），備援排程仍會執行。'),
      ),
    );
    else log(`[mall-clock] dispatch mode=${mode} skipped: GITHUB_DISPATCH_TOKEN is not set`);
  }
  await Promise.all(jobs);
}

export default {
  async scheduled(controller: { scheduledTime: number }, env: Env): Promise<void> {
    await tick(controller.scheduledTime, env);
  },
};
