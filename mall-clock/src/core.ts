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

// UptimeRobot API v3, GET /monitors (official spec: https://cdn.uptimerobot.com/api/openapi.yaml, read 2026-12-22). A read-only key may call it;
// Free plan limit 10 requests a minute, this Worker makes one every 5 minutes. Status values: PAUSED, STARTED, UP, LOOKS_DOWN, DOWN.
export const MONITORS_URL = 'https://api.uptimerobot.com/v3/monitors?limit=200';
export const API_TIMEOUT_MS = 10_000;

export interface Monitor {
  id: number;
  friendlyName: string;
  status: string;
  currentStateDuration?: number; // seconds in the current state
}

export interface Outage {
  name: string;
  since: string; // ISO
}
export type Outages = Record<string, Outage>; // monitor id -> the outage the owner was told about

/** The monitor list, or null when UptimeRobot does not give a usable answer. Null says nothing about our sites. */
export async function readMonitors(key: string, fetchImpl: typeof fetch): Promise<Monitor[] | null> {
  try {
    const res = await fetchImpl(MONITORS_URL, { headers: { authorization: `Bearer ${key}`, accept: 'application/json' }, signal: AbortSignal.timeout(API_TIMEOUT_MS) });
    if (!res.ok) return null;
    const data = ((await res.json()) as { data?: unknown } | null)?.data;
    if (!Array.isArray(data)) return null;
    return data as Monitor[];
  } catch {
    return null;
  }
}

export const KNOWN_STATUSES = new Set(['PAUSED', 'STARTED', 'UP', 'LOOKS_DOWN', 'DOWN']);

/** The entries we can act on, and one log line: how many were read, how many we understand, and the status values we do not. */
export function usableMonitors(raw: unknown[], log: (line: string) => void): Monitor[] {
  const unknown = new Set<string>();
  const usable = (raw as Array<Partial<Monitor> | null>).filter((m): m is Monitor => {
    const ok = !!m && typeof m.id === 'number' && typeof m.friendlyName === 'string' && typeof m.status === 'string' && KNOWN_STATUSES.has(m.status.toUpperCase());
    if (!ok) unknown.add(String(JSON.stringify(m?.status)).slice(0, 30));
    return ok;
  });
  log(`[mall-clock] monitors read=${raw.length} understood=${usable.length}${unknown.size ? ` unknown-status=${[...unknown].join(',')}` : ''}`);
  return usable;
}

export function taipeiTime(iso: string): string {
  const t = new Date(new Date(iso).getTime() + 8 * 3_600_000).toISOString();
  return `${t.slice(0, 10)} ${t.slice(11, 16)}（台灣時間）`;
}

export interface UptimeDeps {
  key: string;
  fetch: typeof fetch;
  load: () => Promise<Outages | null>;
  save: (outages: Outages) => Promise<void>;
  notify: (text: string) => Promise<boolean>;
  log: (line: string) => void;
}

/**
 * One message when a monitor is DOWN (UptimeRobot has already confirmed it), one when it is UP again. Every other status changes nothing;
 * a paused monitor is forgotten. A message that cannot be sent is tried again on the next tick. State is written only when it changes.
 */
export async function runUptime(now: Date, deps: UptimeDeps): Promise<void> {
  const raw = await readMonitors(deps.key, deps.fetch);
  if (!raw) {
    deps.log('[mall-clock] UptimeRobot API did not answer; nothing reported');
    return;
  }
  const monitors = usableMonitors(raw, deps.log);
  const outages: Outages = { ...((await deps.load()) ?? {}) };
  let changed = false;
  for (const m of monitors) {
    const id = String(m.id);
    const status = m.status.toUpperCase();
    const known = outages[id];
    if (status === 'DOWN' && !known) {
      const since = new Date(now.getTime() - Math.max(0, m.currentStateDuration ?? 0) * 1000).toISOString();
      if (await deps.notify(`🔴 ${m.friendlyName} 無法連線\n開始：${taipeiTime(since)}`)) {
        outages[id] = { name: m.friendlyName, since };
        changed = true;
      }
    } else if (status === 'UP' && known) {
      if (await deps.notify(`✅ ${m.friendlyName} 已恢復\n時間：${taipeiTime(now.toISOString())}\n中斷起點：${taipeiTime(known.since)}`)) {
        delete outages[id];
        changed = true;
      }
    } else if (status === 'PAUSED' && known) {
      delete outages[id];
      changed = true;
    }
  }
  if (changed) await deps.save(outages);
}
