// Pure logic for the mall-clock Worker: which jobs a cron tick runs, the digest dispatch call, and the uptime state machine.
// Clock, fetch, sleep, store and notify are injected, so tests never touch the network.

export type Mode = 'digest' | 'instant';

export interface DigestSlot {
  utc: string; // HH:MM, always a multiple of five minutes so the single */5 trigger hits it
  mode: Mode;
}

// TGDIGEST-SCHED-01. The ticket lists 17 11; 11:20 is used so that one */5 trigger can serve every job.
export const DIGEST_SLOTS: ReadonlyArray<DigestSlot> = [
  { utc: '00:25', mode: 'instant' },
  { utc: '11:20', mode: 'digest' },
  { utc: '12:25', mode: 'instant' },
];

export function digestModeAt(at: Date): Mode | null {
  const hhmm = at.toISOString().slice(11, 16);
  return DIGEST_SLOTS.find((s) => s.utc === hhmm)?.mode ?? null;
}

export const DISPATCH_URL = 'https://api.github.com/repos/j172/mall/actions/workflows/tg-daily-digest.yml/dispatches';
export const RETRY_DELAY_MS = 60_000;

export interface DispatchDeps {
  token: string;
  fetch: typeof fetch;
  sleep: (ms: number) => Promise<void>;
  log: (line: string) => void;
}

/** One workflow_dispatch; a single retry after 60 s on a 5xx answer, never on anything else (no retry storm). */
export async function dispatchDigest(mode: Mode, deps: DispatchDeps): Promise<boolean> {
  const send = () =>
    deps.fetch(DISPATCH_URL, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${deps.token}`,
        accept: 'application/vnd.github+json',
        'content-type': 'application/json',
        'user-agent': 'mall-clock',
      },
      body: JSON.stringify({ ref: 'main', inputs: { mode } }),
    });
  try {
    let res = await send();
    if (res.status >= 500) {
      await deps.sleep(RETRY_DELAY_MS);
      res = await send();
    }
    deps.log(`[mall-clock] dispatch mode=${mode} status=${res.status}`);
    return res.ok;
  } catch {
    deps.log(`[mall-clock] dispatch mode=${mode} failed (network)`); // never log the error text: it can carry request details
    return false;
  }
}

export interface Site {
  name: string;
  url: string;
}

export const SITES: ReadonlyArray<Site> = [
  { name: 'mall.j172.tw', url: 'https://mall.j172.tw/' },
  { name: 'health.j172.tw', url: 'https://health.j172.tw/' },
  { name: 'j172.tw', url: 'https://j172.tw/' },
];

export const PROBE_TIMEOUT_MS = 10_000;
export const PROBE_UA = 'data-research-bot/1.0';
export const FAILURES_TO_ALERT = 2;

export interface SiteState {
  fails: number;
  alerted: boolean;
  since: string | null; // ISO time of the first failed probe of the current outage
}

export const UP: SiteState = { fails: 0, alerted: false, since: null };

export type Probe = { ok: true } | { ok: false; why: string };

export async function probeSite(url: string, fetchImpl: typeof fetch, now: Date, timeoutMs = PROBE_TIMEOUT_MS): Promise<Probe> {
  const target = new URL(url);
  target.searchParams.set('uptime', String(now.getTime())); // a cached copy must not hide a dead origin
  try {
    const res = await fetchImpl(target.toString(), {
      headers: { 'user-agent': PROBE_UA, 'cache-control': 'no-cache' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    await res.body?.cancel();
    return res.status === 200 ? { ok: true } : { ok: false, why: `HTTP ${res.status}` };
  } catch (e) {
    const name = e instanceof Error ? e.name : '';
    return { ok: false, why: name === 'TimeoutError' || name === 'AbortError' ? '逾時（超過 10 秒）' : '連線失敗' };
  }
}

export function taipeiTime(iso: string): string {
  const t = new Date(new Date(iso).getTime() + 8 * 3_600_000).toISOString();
  return `${t.slice(0, 10)} ${t.slice(11, 16)}（台灣時間）`;
}

/** The next state for one site, and the message to send (null = stay quiet). */
export function decide(site: Site, prev: SiteState, probe: Probe, now: Date): { next: SiteState; message: string | null } {
  const at = now.toISOString();
  if (probe.ok) {
    const message = prev.alerted ? `✅ ${site.name} 已恢復\n時間：${taipeiTime(at)}\n中斷起點：${taipeiTime(prev.since ?? at)}` : null;
    return { next: UP, message };
  }
  const fails = Math.min(prev.fails + 1, FAILURES_TO_ALERT);
  const since = prev.since ?? at;
  if (prev.alerted || fails < FAILURES_TO_ALERT) return { next: { fails, alerted: prev.alerted, since }, message: null };
  return { next: { fails, alerted: true, since }, message: `🔴 ${site.name} 無法連線\n狀況：${probe.why}\n開始：${taipeiTime(since)}` };
}

export interface UptimeDeps {
  fetch: typeof fetch;
  load: (key: string) => Promise<SiteState | null>;
  save: (key: string, state: SiteState) => Promise<void>;
  notify: (text: string) => Promise<boolean>;
  log: (line: string) => void;
}

const same = (a: SiteState, b: SiteState) => a.fails === b.fails && a.alerted === b.alerted && a.since === b.since;

/**
 * Probe every site, each tracked on its own. The state is written only when it changes (KV free tier: few writes).
 * When a message cannot be sent the old "alerted" value is kept, so the next tick sends it again.
 */
export async function runUptime(sites: ReadonlyArray<Site>, now: Date, deps: UptimeDeps): Promise<void> {
  await Promise.all(
    sites.map(async (site) => {
      try {
        const key = `uptime:${site.name}`;
        const prev = (await deps.load(key)) ?? UP;
        const probe = await probeSite(site.url, deps.fetch, now);
        const { next, message } = decide(site, prev, probe, now);
        let store = next;
        if (message && !(await deps.notify(message))) {
          store = { ...next, alerted: prev.alerted, since: prev.since ?? next.since, fails: next.alerted ? next.fails : prev.fails };
          deps.log(`[mall-clock] ${site.name} message not sent, will retry`);
        }
        if (!same(prev, store)) await deps.save(key, store);
        if (!probe.ok) deps.log(`[mall-clock] ${site.name} probe failed: ${probe.why}`);
      } catch {
        deps.log(`[mall-clock] ${site.name} check errored`);
      }
    }),
  );
}
