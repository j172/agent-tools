import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import type { Db } from '../src/db.ts';

/** Real SQLite (same engine family as D1) with the real migration applied. */
export function memDb(): Db {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(readFileSync(new URL('../migrations/0001_init.sql', import.meta.url), 'utf8'));
  return {
    async all<T>(sql: string, params: unknown[] = []) { return sqlite.prepare(sql).all(...(params as never[])) as T[]; },
    async run(sql: string, params: unknown[] = []) { return { changes: Number(sqlite.prepare(sql).run(...(params as never[])).changes) }; },
  };
}

export const T0 = new Date('2026-12-09T01:00:00.000Z');
export const GOOD = { site: 'health', kind: 'sitedown', severity: 'urgent', id: 'sitedown:health:2026-12-09t01-00', consecutive: 2, firstFailedAt: '2026-12-09T00:55:00Z', lastSeen: '2026-12-09T01:00:00Z', summary: 'health home returns 502' };
