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
export async function readMonitors(key: string, fetchImpl: typeof fetch, onStatus?: (status: number) => void): Promise<Monitor[] | null> {
  try {
    const res = await fetchImpl(MONITORS_URL, { headers: { authorization: `Bearer ${key}`, accept: 'application/json' }, signal: AbortSignal.timeout(API_TIMEOUT_MS) });
    onStatus?.(res.status);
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

/** true: Telegram took it. false: Telegram clearly refused. 'unknown': no answer, it may have been delivered. */
export type Delivery = boolean | 'unknown';

/** KV allows one write a second on a key: a second write to the same key waits this long. */
export const KV_WRITE_GAP_MS = 1_100;

export const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export interface AlertDeps {
  load: () => Promise<string | null>;
  save: (day: string) => Promise<void>;
  notify: (text: string) => Promise<Delivery>;
  log: (line: string) => void;
  sleep?: (ms: number) => Promise<void>;
}

/** A problem of this Worker itself: at most one message a day (Taiwan date). The day is written before sending, so it never repeats every tick. */
export async function alertOncePerDay(kind: string, text: string, now: Date, deps: AlertDeps): Promise<void> {
  const day = new Date(now.getTime() + 8 * 3_600_000).toISOString().slice(0, 10);
  try {
    if ((await deps.load()) === day) return;
    await deps.save(day);
  } catch {
    deps.log(`[mall-clock] ${kind}: state not available, message not sent; next time tries again`);
    return;
  }
  const result = await deps.notify(text);
  if (result === 'unknown') deps.log(`[mall-clock] ${kind}: no answer from Telegram, counted as sent`);
  if (result !== false) return;
  await (deps.sleep ?? pause)(KV_WRITE_GAP_MS);
  await deps.save('').catch(() => deps.log(`[mall-clock] ${kind}: Telegram refused and the state could not be taken back; today's message is lost`));
}

export interface UptimeDeps {
  key: string;
  fetch: typeof fetch;
  load: () => Promise<Outages | null>;
  save: (outages: Outages) => Promise<void>;
  notify: (text: string) => Promise<Delivery>;
  log: (line: string) => void;
  sleep?: (ms: number) => Promise<void>;
  /** UptimeRobot refused the key (401/403): the monitors are not being watched */
  denied?: (status: number) => Promise<void>;
}

/**
 * One message when a monitor is DOWN (UptimeRobot has already confirmed it), one when it is UP again. Every other status changes nothing;
 * a paused monitor is forgotten. The state is written BEFORE the message goes out, so a failed write or a lost answer never repeats an alert
 * every tick: write failed = nothing sent, tried again; Telegram refused = state taken back, tried again; no answer = counted as sent (logged).
 */
export async function runUptime(now: Date, deps: UptimeDeps): Promise<void> {
  let status = 0;
  const raw = await readMonitors(deps.key, deps.fetch, (s) => void (status = s));
  if (!raw) {
    if (status === 401 || status === 403) {
      deps.log(`[mall-clock] UptimeRobot refused the key (${status}); the monitors are not being watched`);
      await deps.denied?.(status);
    } else deps.log('[mall-clock] UptimeRobot API did not answer; nothing reported');
    return;
  }
  const monitors = usableMonitors(raw, deps.log);
  const outages: Outages = { ...((await deps.load()) ?? {}) };
  let changed = false;
  const messages: Array<{ id: string; text: string; before: Outage | undefined }> = [];
  for (const m of monitors) {
    const id = String(m.id);
    const status = m.status.toUpperCase();
    const known = outages[id];
    if (status === 'DOWN' && !known) {
      const since = new Date(now.getTime() - Math.max(0, m.currentStateDuration ?? 0) * 1000).toISOString();
      outages[id] = { name: m.friendlyName, since };
      messages.push({ id, text: `🔴 ${m.friendlyName} 無法連線\n開始：${taipeiTime(since)}`, before: known });
      changed = true;
    } else if (status === 'UP' && known) {
      delete outages[id];
      messages.push({ id, text: `✅ ${m.friendlyName} 已恢復\n時間：${taipeiTime(now.toISOString())}\n中斷起點：${taipeiTime(known.since)}`, before: known });
      changed = true;
    } else if (status === 'PAUSED' && known) {
      delete outages[id];
      changed = true;
    }
  }
  if (!changed) return;
  try {
    await deps.save({ ...outages });
  } catch {
    deps.log('[mall-clock] state write failed; nothing sent, the next run tries again');
    return;
  }
  const refused: string[] = [];
  for (const msg of messages) {
    const result = await deps.notify(msg.text);
    if (result === 'unknown') deps.log(`[mall-clock] no answer from Telegram for monitor ${msg.id}, counted as sent`);
    if (result !== false) continue;
    refused.push(msg.id);
    if (msg.before) outages[msg.id] = msg.before;
    else delete outages[msg.id];
  }
  if (!refused.length) return;
  await (deps.sleep ?? pause)(KV_WRITE_GAP_MS);
  await deps.save({ ...outages }).catch(() => deps.log(`[mall-clock] Telegram refused and the state could not be taken back; alert lost for monitor ${refused.join(',')}`));
}
