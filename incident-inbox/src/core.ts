import type { Db } from './db.ts';
import type { Identity, Site } from './auth.ts';

/** Things a watcher found that a team member should look at. Not incidents: never urgent, and left out of the incident list. */
export const FIND_KINDS = ['news-find', 'event-find'] as const;
export const KINDS = ['sitedown', 'stale', 'sync', 'backup', 'deploy', 'heartbeat_missed', ...FIND_KINDS] as const;
const isFind = (kind: unknown): boolean => (FIND_KINDS as readonly unknown[]).includes(kind);
const FIND_SQL = `(${FIND_KINDS.map((k) => `'${k}'`).join(',')})`;
export const MAX_SOURCE = 1000;
export const UNCLAIMED_MS = 3 * 3600_000;
export const SEVERITIES = ['urgent', 'normal'] as const;
export const MAX_OPEN_PER_SITE = 200;
export const RETENTION_DAYS = 30;
export const MAX_SUMMARY = 200;
export const MAX_RESOLUTION = 2000;

export type Fail = { ok: false; error: string; detail?: string };
export type Ok<T> = { ok: true } & T;
const fail = (error: string, detail?: string): Fail => ({ ok: false, error, detail });

export interface IncidentRow {
  id: number; site: Site; ext_id: string; kind: string; severity: string; consecutive: number;
  first_failed_at: string; last_seen: string; summary: string; status: 'open' | 'claimed' | 'resolved';
  claimed_by: string | null; claimed_at: string | null; resolved_at: string | null; resolution: string | null; created_at: string;
  /** Finds only (migration 0003). */
  source?: string | null;
}

export function view(r: IncidentRow) {
  return {
    id: r.id, site: r.site, ext_id: r.ext_id, kind: r.kind, severity: r.severity, consecutive: r.consecutive,
    firstFailedAt: r.first_failed_at, lastSeen: r.last_seen, summary: r.summary, status: r.status,
    claimedBy: r.claimed_by, claimedAt: r.claimed_at, resolvedAt: r.resolved_at, resolution: r.resolution, createdAt: r.created_at,
    ...(isFind(r.kind) ? { source: r.source ?? null } : {}),
  };
}

// Credential-looking text is refused so tokens never travel through tickets: bearer strings, "password=..." pairs, long opaque runs.
const SECRET_PATTERNS = [/bearer\s+\S{8,}/i, /\b(password|passwd|otp|api[_-]?key|secret|token)\b\s*[:=]\s*\S+/i, /[A-Za-z0-9_-]{32,}/];
export const looksLikeSecret = (text: string): boolean => SECRET_PATTERNS.some((r) => r.test(text));

const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?Z$/;
const isIso = (v: unknown): v is string => typeof v === 'string' && ISO_UTC.test(v) && !Number.isNaN(Date.parse(v));
const ID_RE = /^[a-z0-9:_.-]{1,120}$/;

/** The site a sender identity speaks for; only mall and health may post. */
const senderSite = (who: Identity): Site | null => (who === 'mall' || who === 'health' ? who : null);
/** The site a claiming session works on. */
const claimerSite = (who: Identity): Site | null => (who === 'mallsa' ? 'mall' : who === 'hsa' ? 'health' : null);

export interface IncidentArgs {
  site?: unknown; kind?: unknown; severity?: unknown; id?: unknown; consecutive?: unknown;
  firstFailedAt?: unknown; lastSeen?: unknown; summary?: unknown;
  /** true = the sender says the fault is gone: closes its own ticket. */
  recovered?: unknown;
  /** Finds only: the address the find was read at. */
  source?: unknown;
}

function isPlainAddress(v: unknown): v is string {
  if (typeof v !== 'string' || v.length > MAX_SOURCE || /(token|key|password|secret)=/i.test(v)) return false;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && !u.username && !u.password;
  } catch {
    return false;
  }
}

export const RECOVERED_RESOLUTION = 'recovered by sender';
/** A fault the sender closed itself and that is back this soon is flapping: open again, but not news. */
export const FLAP_MS = 30 * 60_000;
/** A sender's clock may run this far ahead; a time beyond it counts as now. */
const MAX_AHEAD_MS = 5 * 60_000;

/** What the sender is told about its own ticket: whether it is open, and whether someone has really taken it. */
type Posted = Ok<{ id: number; deduped: boolean; status: IncidentRow['status']; claimedAt: string | null }>;
const posted = (id: number, deduped: boolean, status: IncidentRow['status'], claimedAt: string | null): Posted => ({ ok: true, id, deduped, status, claimedAt });

export async function postIncident(db: Db, who: Identity, a: IncidentArgs, now: Date): Promise<Posted | Fail> {
  const site = senderSite(who);
  if (!site) return fail('forbidden', `${who} may not post incidents`);
  if (a.site !== site) return fail('bad_site', `${who} may only post site=${site}`);
  if (typeof a.kind !== 'string' || !(KINDS as readonly string[]).includes(a.kind)) return fail('bad_kind', `kind must be one of ${KINDS.join(', ')}`);
  if (typeof a.severity !== 'string' || !(SEVERITIES as readonly string[]).includes(a.severity)) return fail('bad_severity', 'severity must be urgent or normal');
  if (typeof a.id !== 'string' || !ID_RE.test(a.id)) return fail('bad_id', 'id must match [a-z0-9:_.-], 1-120 chars');
  if (!Number.isInteger(a.consecutive) || (a.consecutive as number) < 1 || (a.consecutive as number) > 1_000_000) return fail('bad_consecutive', 'consecutive must be a positive integer');
  if (!isIso(a.firstFailedAt) || !isIso(a.lastSeen)) return fail('bad_time', 'firstFailedAt and lastSeen must be ISO 8601 UTC (Z)');
  if (typeof a.summary !== 'string' || a.summary.length < 1 || a.summary.length > MAX_SUMMARY) return fail('bad_summary', `summary must be 1-${MAX_SUMMARY} chars`);
  if (looksLikeSecret(a.summary) || looksLikeSecret(a.id)) return fail('credential_like_text', 'text that looks like a credential is refused');
  const find = isFind(a.kind);
  if (find && a.severity !== 'normal') return fail('bad_severity', 'a find is never urgent');
  if (find && a.source !== undefined && !isPlainAddress(a.source)) return fail('bad_source_address', 'source must be an https address without credentials');

  const existing = await db.all<IncidentRow>('SELECT * FROM incidents WHERE site = ? AND ext_id = ?', [site, a.id]);
  if (a.recovered !== undefined && typeof a.recovered !== 'boolean') return fail('bad_recovered', 'recovered must be true or false');
  const seen = Date.parse(a.lastSeen) > now.getTime() + MAX_AHEAD_MS ? now.toISOString() : a.lastSeen;
  const row0 = existing[0];
  // an id names one thing: a find may not take over an incident's row, nor the reverse
  if (row0 && isFind(row0.kind) !== find) return fail('bad_kind', 'this id belongs to the other class (find or incident)');
  // what the ticket is after another report won the race
  const current = async () => {
    const [r] = await db.all<IncidentRow>('SELECT * FROM incidents WHERE id = ?', [row0.id]);
    return posted(r.id, true, r.status, r.claimed_at);
  };
  if (a.recovered === true) {
    if (!row0) return fail('not_found');
    // a late "recovered" that is older than the newest report must not close a fault that is back
    if (row0.status === 'resolved' || Date.parse(seen) < Date.parse(row0.last_seen)) return posted(row0.id, true, row0.status, row0.claimed_at);
    const r = await db.run("UPDATE incidents SET status = 'resolved', resolved_at = ?, resolution = ?, last_seen = ? WHERE id = ? AND status != 'resolved'", [now.toISOString(), RECOVERED_RESOLUTION, seen, row0.id]);
    return r.changes === 0 ? current() : posted(row0.id, true, 'resolved', row0.claimed_at);
  }
  if (row0) {
    // Back after the repair: seen later than the repair. A late repeat of the old report is not.
    if (row0.status === 'resolved' && Date.parse(seen) > Date.parse(row0.resolved_at ?? '')) {
      const flapping = row0.resolution === RECOVERED_RESOLUTION && now.getTime() - Date.parse(row0.resolved_at ?? '') < FLAP_MS;
      // what helped last time stays readable on the reopened ticket
      const earlier = row0.resolution && row0.resolution !== RECOVERED_RESOLUTION ? `earlier: ${row0.resolution.replace(/^earlier: /, '')}` : null;
      const r = await db.run(
        "UPDATE incidents SET status = 'open', claimed_by = NULL, claimed_at = NULL, resolved_at = NULL, resolution = ?, first_failed_at = ?, last_seen = ?, consecutive = ?, severity = ?, summary = ?, created_at = ? WHERE id = ? AND status = 'resolved'",
        [earlier, a.firstFailedAt, seen, a.consecutive, a.severity, a.summary, now.toISOString(), row0.id],
      );
      return r.changes === 0 ? current() : posted(row0.id, flapping, 'open', null); // after a repair by a person it is news
    }
    if (row0.status !== 'resolved') {
      const latest = Date.parse(seen) >= Date.parse(row0.last_seen) ? seen : row0.last_seen;
      await db.run('UPDATE incidents SET last_seen = ?, consecutive = ?, severity = ?, summary = ? WHERE id = ?', [latest, a.consecutive, a.severity, a.summary, row0.id]);
    }
    return posted(row0.id, true, row0.status, row0.claimed_at);
  }
  // finds have their own room, so that a noisy watcher can never keep a real incident out
  const open = await db.all<{ n: number }>(`SELECT COUNT(*) AS n FROM incidents WHERE site = ? AND status != 'resolved' AND kind ${find ? 'IN' : 'NOT IN'} ${FIND_SQL}`, [site]);
  if (Number(open[0]?.n ?? 0) >= MAX_OPEN_PER_SITE) return fail('too_many_open', `more than ${MAX_OPEN_PER_SITE} unresolved incidents for ${site}`);
  await db.run(
    'INSERT INTO incidents (site, ext_id, kind, severity, consecutive, first_failed_at, last_seen, summary, status, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    [site, a.id, a.kind, a.severity, a.consecutive, a.firstFailedAt, seen, a.summary, 'open', now.toISOString()],
  );
  const row = await db.all<{ id: number }>('SELECT id FROM incidents WHERE site = ? AND ext_id = ?', [site, a.id]);
  if (find && a.source !== undefined) await db.run('UPDATE incidents SET source = ? WHERE id = ?', [a.source, row[0].id]);
  return posted(row[0].id, false, 'open', null);
}

export interface HeartbeatArgs { site?: unknown; source?: unknown; intervalSeconds?: unknown }

export async function postHeartbeat(db: Db, who: Identity, a: HeartbeatArgs, now: Date): Promise<Ok<{ site: Site; source: string }> | Fail> {
  const site = senderSite(who);
  if (!site) return fail('forbidden', `${who} may not post heartbeats`);
  if (a.site !== site) return fail('bad_site', `${who} may only post site=${site}`);
  if (typeof a.source !== 'string' || !/^[a-z0-9_.-]{1,40}$/.test(a.source)) return fail('bad_source', 'source must match [a-z0-9_.-], 1-40 chars');
  if (!Number.isInteger(a.intervalSeconds) || (a.intervalSeconds as number) < 30 || (a.intervalSeconds as number) > 7 * 86400) return fail('bad_interval', 'intervalSeconds must be an integer 30..604800');
  await db.run(
    'INSERT INTO heartbeats (site, source, interval_seconds, last_at) VALUES (?,?,?,?) ON CONFLICT(site, source) DO UPDATE SET interval_seconds = excluded.interval_seconds, last_at = excluded.last_at',
    [site, a.source, a.intervalSeconds, now.toISOString()],
  );
  return { ok: true, site, source: a.source };
}

/** Waiting time counted only from 06:00 to 24:00 Taipei: a find made at night is not overdue at breakfast. */
export function daytimeWaited(from: number, to: number): number {
  const day = 86400_000;
  const tw = 8 * 3600_000;
  let total = 0;
  for (let d = Math.floor((from + tw) / day) * day - tw; d < to; d += day) total += Math.max(0, Math.min(to, d + day) - Math.max(from, d + 6 * 3600_000));
  return total;
}

/** `which`: nothing = incidents only (as before); 'finds' = finds only; 'unclaimed_finds' = open finds no lane took in 3 daytime hours. */
export async function listIncidents(db: Db, who: Identity, status?: unknown, limit?: unknown, which?: unknown, now: Date = new Date()): Promise<Ok<{ incidents: ReturnType<typeof view>[] }> | Fail> {
  if (status !== undefined && status !== 'open' && status !== 'claimed' && status !== 'resolved') return fail('bad_status');
  if (which !== undefined && which !== 'finds' && which !== 'unclaimed_finds') return fail('bad_which');
  const n = Math.min(Math.max(Number.isInteger(limit) ? (limit as number) : 50, 1), 200);
  // Claimers see their own site; the routine sees both (read only); senders see nothing here.
  const site = claimerSite(who);
  if (!site && who !== 'routine') return fail('forbidden', `${who} may not list incidents`);
  const where: string[] = [`kind ${which ? 'IN' : 'NOT IN'} ${FIND_SQL}`]; const params: unknown[] = [];
  if (site) { where.push('site = ?'); params.push(site); }
  if (which === 'unclaimed_finds') where.push("status = 'open'");
  else if (status) { where.push('status = ?'); params.push(status); }
  const rows = await db.all<IncidentRow>(`SELECT * FROM incidents WHERE ${where.join(' AND ')} ORDER BY (severity = 'urgent') DESC, id LIMIT ?`, [...params, which === 'unclaimed_finds' ? 200 : n]);
  const due = which === 'unclaimed_finds' ? rows.filter((r) => daytimeWaited(Date.parse(r.created_at), now.getTime()) >= UNCLAIMED_MS).slice(0, n) : rows;
  return { ok: true, incidents: due.map(view) };
}

export async function claimIncident(db: Db, who: Identity, id: unknown, now: Date, lane?: unknown): Promise<Ok<{ incident: ReturnType<typeof view> }> | Fail> {
  const site = claimerSite(who);
  if (!site) return fail('forbidden', `${who} may not claim incidents`);
  if (!Number.isInteger(id)) return fail('bad_id');
  if (lane !== undefined && (typeof lane !== 'string' || !/^[A-Za-z0-9-]{1,20}$/.test(lane))) return fail('bad_lane');
  // the lane is recorded on finds only; an incident keeps the claimer's identity, as before
  const r = await db.run(`UPDATE incidents SET status = 'claimed', claimed_by = CASE WHEN ? IS NOT NULL AND kind IN ${FIND_SQL} THEN ? ELSE ? END, claimed_at = ? WHERE id = ? AND site = ? AND status = 'open'`, [lane ?? null, `${who}:${lane}`, who, now.toISOString(), id, site]);
  const row = await db.all<IncidentRow>('SELECT * FROM incidents WHERE id = ? AND site = ?', [id, site]);
  if (!row.length) return fail('not_found');
  if (r.changes === 0) return fail('not_open', `status is ${row[0].status}`);
  return { ok: true, incident: view(row[0]) };
}

export async function resolveIncident(db: Db, who: Identity, id: unknown, resolution: unknown, now: Date): Promise<Ok<{ incident: ReturnType<typeof view> }> | Fail> {
  const site = claimerSite(who);
  if (!site) return fail('forbidden', `${who} may not resolve incidents`);
  if (!Number.isInteger(id)) return fail('bad_id');
  if (resolution !== undefined && (typeof resolution !== 'string' || resolution.length > MAX_RESOLUTION)) return fail('bad_resolution');
  if (typeof resolution === 'string' && looksLikeSecret(resolution)) return fail('credential_like_text', 'text that looks like a credential is refused');
  const row = await db.all<IncidentRow>('SELECT * FROM incidents WHERE id = ? AND site = ?', [id, site]);
  if (!row.length) return fail('not_found');
  if (row[0].status === 'resolved') return { ok: true, incident: view(row[0]) }; // second call is a no-op
  await db.run("UPDATE incidents SET status = 'resolved', resolved_at = ?, resolution = ? WHERE id = ?", [now.toISOString(), resolution ?? null, id]);
  const after = await db.all<IncidentRow>('SELECT * FROM incidents WHERE id = ?', [id]);
  return { ok: true, incident: view(after[0]) };
}

/** Retention: resolved tickets and stale heartbeats older than RETENTION_DAYS go away. */
export async function purgeOld(db: Db, now: Date): Promise<void> {
  const cutoff = new Date(now.getTime() - RETENTION_DAYS * 86400_000).toISOString();
  await db.run("DELETE FROM incidents WHERE status = 'resolved' AND resolved_at < ?", [cutoff]);
  await db.run('DELETE FROM heartbeats WHERE last_at < ?', [cutoff]);
}
