import { test } from 'node:test';
import assert from 'node:assert/strict';
import { postIncident, postHeartbeat, listIncidents, claimIncident, resolveIncident, purgeOld, MAX_OPEN_PER_SITE } from '../src/core.ts';
import { GOOD, T0, memDb } from './helpers.ts';

test('post then upsert on the same id (no second ticket)', async () => {
  const db = memDb();
  const a = await postIncident(db, 'health', GOOD, T0);
  assert.deepEqual([a.ok, (a as any).deduped], [true, false]);
  const b = await postIncident(db, 'health', { ...GOOD, consecutive: 5, lastSeen: '2026-12-09T01:10:00Z', severity: 'normal' }, T0);
  assert.equal((b as any).deduped, true);
  assert.equal((b as any).id, (a as any).id);
  const l = (await listIncidents(db, 'hsa')) as any;
  assert.equal(l.incidents.length, 1);
  assert.deepEqual([l.incidents[0].consecutive, l.incidents[0].severity], [5, 'normal']);
});

test('identity must match site; claimers and routine cannot post', async () => {
  const db = memDb();
  assert.equal(((await postIncident(db, 'mall', GOOD, T0)) as any).error, 'bad_site');
  for (const w of ['mallsa', 'hsa', 'routine'] as const) assert.equal(((await postIncident(db, w, GOOD, T0)) as any).error, 'forbidden');
});

test('validation: kind, severity, id, consecutive, time, summary', async () => {
  const db = memDb();
  const bad = async (patch: object, err: string) => assert.equal(((await postIncident(db, 'health', { ...GOOD, ...patch }, T0)) as any).error, err);
  await bad({ kind: 'nope' }, 'bad_kind');
  await bad({ severity: 'high' }, 'bad_severity');
  await bad({ id: 'Has Space' }, 'bad_id');
  await bad({ id: 'a'.repeat(121) }, 'bad_id');
  await bad({ consecutive: 0 }, 'bad_consecutive');
  await bad({ consecutive: '2' }, 'bad_consecutive');
  await bad({ lastSeen: '2026-12-09 01:00' }, 'bad_time');
  await bad({ firstFailedAt: '2026-12-09T09:00:00+08:00' }, 'bad_time');
  await bad({ summary: '' }, 'bad_summary');
  await bad({ summary: 'x'.repeat(201) }, 'bad_summary');
});

test('credential-looking text is refused', async () => {
  const db = memDb();
  for (const s of ['Bearer abcdefgh12345', 'password=hunter2', 'api_key: abc', 'x'.repeat(10) + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6']) {
    assert.equal(((await postIncident(db, 'health', { ...GOOD, summary: s }, T0)) as any).error, 'credential_like_text', s);
  }
});

test('open-incident cap per site', async () => {
  const db = memDb();
  for (let i = 0; i < MAX_OPEN_PER_SITE; i++) assert.equal((await postIncident(db, 'health', { ...GOOD, id: `x:${i}` }, T0)).ok, true);
  assert.equal(((await postIncident(db, 'health', { ...GOOD, id: 'x:over' }, T0)) as any).error, 'too_many_open');
  assert.equal((await postIncident(db, 'mall', { ...GOOD, site: 'mall', id: 'x:mall' }, T0)).ok, true);
});

test('claim and resolve are site-scoped; resolve twice is a no-op', async () => {
  const db = memDb();
  const id = ((await postIncident(db, 'health', GOOD, T0)) as any).id;
  assert.equal(((await claimIncident(db, 'mallsa', id, T0)) as any).error, 'not_found');
  assert.equal((await claimIncident(db, 'hsa', id, T0)).ok, true);
  assert.equal(((await claimIncident(db, 'hsa', id, T0)) as any).error, 'not_open');
  assert.equal(((await resolveIncident(db, 'mallsa', id, 'x', T0)) as any).error, 'not_found');
  assert.equal(((await resolveIncident(db, 'routine', id, 'x', T0)) as any).error, 'forbidden');
  const r1 = (await resolveIncident(db, 'hsa', id, 'restarted', T0)) as any;
  const r2 = (await resolveIncident(db, 'hsa', id, 'again', new Date(T0.getTime() + 1000))) as any;
  assert.deepEqual([r1.incident.status, r2.incident.resolution], ['resolved', 'restarted']);
});

test('list: urgent first, site-scoped, routine sees both, senders none', async () => {
  const db = memDb();
  await postIncident(db, 'health', { ...GOOD, id: 'n:1', severity: 'normal' }, T0);
  await postIncident(db, 'health', { ...GOOD, id: 'u:1' }, T0);
  await postIncident(db, 'mall', { ...GOOD, site: 'mall', id: 'm:1' }, T0);
  const h = (await listIncidents(db, 'hsa')) as any;
  assert.deepEqual(h.incidents.map((i: any) => i.ext_id), ['u:1', 'n:1']);
  assert.equal(((await listIncidents(db, 'routine')) as any).incidents.length, 3);
  assert.equal(((await listIncidents(db, 'health')) as any).error, 'forbidden');
});

test('heartbeat: upsert, site match, bounds', async () => {
  const db = memDb();
  assert.equal((await postHeartbeat(db, 'mall', { site: 'mall', source: 'pc', intervalSeconds: 600 }, T0)).ok, true);
  assert.equal((await postHeartbeat(db, 'mall', { site: 'mall', source: 'pc', intervalSeconds: 300 }, new Date(T0.getTime() + 1000))).ok, true);
  const rows = await db.all<any>('SELECT * FROM heartbeats');
  assert.deepEqual([rows.length, rows[0].interval_seconds], [1, 300]);
  assert.equal(((await postHeartbeat(db, 'mall', { site: 'health', source: 'pc', intervalSeconds: 600 }, T0)) as any).error, 'bad_site');
  assert.equal(((await postHeartbeat(db, 'mall', { site: 'mall', source: 'PC!', intervalSeconds: 600 }, T0)) as any).error, 'bad_source');
  assert.equal(((await postHeartbeat(db, 'mall', { site: 'mall', source: 'pc', intervalSeconds: 5 }, T0)) as any).error, 'bad_interval');
});

test('retention purges old resolved tickets and heartbeats only', async () => {
  const db = memDb();
  const a = ((await postIncident(db, 'health', GOOD, T0)) as any).id;
  await postIncident(db, 'health', { ...GOOD, id: 'keep:open' }, T0);
  await resolveIncident(db, 'hsa', a, 'ok', T0);
  await postHeartbeat(db, 'mall', { site: 'mall', source: 'pc', intervalSeconds: 600 }, T0);
  await purgeOld(db, new Date(T0.getTime() + 31 * 86400_000));
  assert.deepEqual((await db.all<any>('SELECT ext_id FROM incidents')).map((r) => r.ext_id), ['keep:open']);
  assert.equal((await db.all('SELECT * FROM heartbeats')).length, 0);
});

const later = (min: number) => new Date(T0.getTime() + min * 60_000);

test('same fault after the repair opens the ticket again, once; a late repeat of the old report does not', async () => {
  const db = memDb();
  const id = ((await postIncident(db, 'health', GOOD, T0)) as any).id;
  await claimIncident(db, 'hsa', id, later(1));
  await resolveIncident(db, 'hsa', id, 'restarted', later(5));
  const late = (await postIncident(db, 'health', { ...GOOD, lastSeen: later(4).toISOString() }, later(6))) as any;
  assert.deepEqual([late.deduped, late.status], [true, 'resolved']);
  const back = (await postIncident(db, 'health', { ...GOOD, lastSeen: later(10).toISOString() }, later(10))) as any;
  assert.deepEqual([back.id, back.deduped, back.status, back.claimedAt], [id, false, 'open', null]);
  const row = (await listIncidents(db, 'hsa', 'open') as any).incidents[0];
  assert.deepEqual([row.claimedBy, row.resolvedAt, row.resolution], [null, null, 'earlier: restarted']);
});

test('same fault while still open or claimed is a repeat, and the answer says whether it is taken', async () => {
  const db = memDb();
  const id = ((await postIncident(db, 'health', GOOD, T0)) as any).id;
  const open = (await postIncident(db, 'health', GOOD, later(1))) as any;
  assert.deepEqual([open.deduped, open.status, open.claimedAt], [true, 'open', null]);
  await claimIncident(db, 'hsa', id, later(2));
  const taken = (await postIncident(db, 'health', GOOD, later(3))) as any;
  assert.deepEqual([taken.deduped, taken.status, taken.claimedAt], [true, 'claimed', later(2).toISOString()]);
  assert.equal(((await listIncidents(db, 'hsa')) as any).incidents.length, 1);
});

test('recovered closes only the own ticket; unknown id makes nothing; an old recovered does not close a newer report', async () => {
  const db = memDb();
  const gone = (min: number) => ({ ...GOOD, recovered: true, lastSeen: later(min).toISOString() });
  assert.equal(((await postIncident(db, 'health', gone(1), later(1))) as any).error, 'not_found');
  assert.equal((await db.all('SELECT * FROM incidents')).length, 0);
  await postIncident(db, 'health', { ...GOOD, lastSeen: later(5).toISOString() }, later(5));
  assert.equal(((await postIncident(db, 'mall', { ...gone(6), site: 'mall' }, later(6))) as any).error, 'not_found');
  assert.equal(((await postIncident(db, 'health', gone(4), later(6))) as any).status, 'open');
  assert.equal(((await postIncident(db, 'health', gone(7), later(7))) as any).status, 'resolved');
  assert.equal(((await postIncident(db, 'health', gone(8), later(8))) as any).status, 'resolved');
  assert.equal((await db.all<any>('SELECT resolution FROM incidents'))[0].resolution, 'recovered by sender');
});

test('a flapping fault is one piece of news; after half an hour of quiet it is news again', async () => {
  const db = memDb();
  const at = (min: number, more: object = {}) => postIncident(db, 'health', { ...GOOD, lastSeen: later(min).toISOString(), ...more }, later(min)) as Promise<any>;
  const answers = [];
  for (const min of [0, 4, 8]) {
    answers.push((await at(min)).deduped);
    assert.equal((await at(min + 2, { recovered: true })).status, 'resolved');
  }
  assert.deepEqual(answers, [false, true, true]);
  const back = await at(45);
  assert.deepEqual([back.deduped, back.status], [false, 'open']);
});

test('a clock running ahead and an older repeat cannot block or wrongly close a ticket', async () => {
  const db = memDb();
  await postIncident(db, 'health', { ...GOOD, lastSeen: later(600).toISOString() }, later(0));
  assert.equal(((await postIncident(db, 'health', { ...GOOD, recovered: true, lastSeen: later(2).toISOString() }, later(2))) as any).status, 'resolved');
  await postIncident(db, 'health', { ...GOOD, id: 'x:late', lastSeen: later(20).toISOString() }, later(20));
  await postIncident(db, 'health', { ...GOOD, id: 'x:late', lastSeen: later(10).toISOString() }, later(21));
  assert.equal(((await postIncident(db, 'health', { ...GOOD, id: 'x:late', recovered: true, lastSeen: later(15).toISOString() }, later(22))) as any).status, 'open');
});

test('two reports at once reopen once', async () => {
  const db = memDb();
  const id = ((await postIncident(db, 'health', GOOD, T0)) as any).id;
  await resolveIncident(db, 'hsa', id, 'restarted', later(5));
  const again = { ...GOOD, lastSeen: later(10).toISOString() };
  const both = (await Promise.all([postIncident(db, 'health', again, later(10)), postIncident(db, 'health', again, later(10))])) as any[];
  assert.deepEqual(both.map((r) => r.deduped).sort(), [false, true]);
});
