// Watcher finds: never urgent, outside the incident list, their own cap, and a lane with a 3 hour daytime wait.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { claimIncident, daytimeWaited, KINDS, listIncidents, MAX_OPEN_PER_SITE, postIncident } from '../src/core.ts';
import { GOOD, memDb, T0 } from './helpers.ts';

async function findDb() {
  const db = memDb();
  await db.run(readFileSync(new URL('../migrations/0003_find_source.sql', import.meta.url), 'utf8').split('\n').filter((l) => !l.startsWith('--')).join(' '));
  return db;
}
const find = { ...GOOD, site: 'mall', kind: 'news-find', severity: 'normal', id: 'news-find:a', summary: 'actor: left agency', source: 'https://news.example.test/rss/articles/' + 'A'.repeat(60) };
const tw = (s: string) => new Date(s + '+08:00');

test('the six incident kinds are still the first six', () => {
  assert.deepEqual(KINDS.slice(0, 6), ['sitedown', 'stale', 'sync', 'backup', 'deploy', 'heartbeat_missed']);
});

test('a find keeps its address, is never urgent, and is not in the incident list', async () => {
  const db = await findDb();
  assert.equal((await postIncident(db, 'mall', { ...find, severity: 'urgent' }, T0)).ok, false);
  assert.equal((await postIncident(db, 'mall', { ...find, source: 'http://example.test/a' }, T0)).ok, false);
  assert.equal((await postIncident(db, 'mall', find, T0)).ok, true);
  const incidents = await listIncidents(db, 'mallsa');
  assert.equal(incidents.ok && incidents.incidents.length, 0);
  const finds = await listIncidents(db, 'mallsa', undefined, undefined, 'finds');
  assert.equal(finds.ok && finds.incidents[0].source, find.source);
});

test('an incident still works without the new column', async () => {
  const db = memDb();
  assert.equal((await postIncident(db, 'health', GOOD, T0)).ok, true);
  const r = await listIncidents(db, 'hsa');
  assert.equal(r.ok && r.incidents.length, 1);
  assert.equal(r.ok && 'source' in r.incidents[0], false);
});

test('a full set of finds does not keep an incident out', async () => {
  const db = await findDb();
  for (let i = 0; i < MAX_OPEN_PER_SITE; i += 1) await postIncident(db, 'mall', { ...find, id: 'news-find:' + i }, T0);
  assert.equal((await postIncident(db, 'mall', { ...find, id: 'news-find:over' }, T0)).ok, false);
  assert.equal((await postIncident(db, 'mall', { ...GOOD, site: 'mall' }, T0)).ok, true);
});

test('an id cannot move between finds and incidents', async () => {
  const db = await findDb();
  const incident = { ...GOOD, site: 'mall', severity: 'normal' };
  await postIncident(db, 'mall', incident, T0);
  await postIncident(db, 'mall', find, T0);
  for (const other of [{ ...find, id: incident.id }, { ...incident, id: find.id, severity: 'urgent' }, { ...incident, id: find.id, recovered: true }]) {
    const r = await postIncident(db, 'mall', other, T0);
    assert.equal(r.ok === false && r.error, 'bad_kind');
  }
  const [one] = await db.all<{ kind: string; severity: string; summary: string; status: string }>('SELECT * FROM incidents WHERE ext_id = ?', [find.id]);
  assert.deepEqual([one.kind, one.severity, one.summary, one.status], ['news-find', 'normal', find.summary, 'open']);
});

test('night hours do not count toward the 3 hours', () => {
  assert.equal(daytimeWaited(+tw('2027-01-02T23:00:00'), +tw('2027-01-03T08:00:00')), 3 * 3600_000);
  assert.equal(daytimeWaited(+tw('2027-01-03T01:00:00'), +tw('2027-01-03T06:00:00')), 0);
  assert.equal(daytimeWaited(+tw('2027-01-03T10:00:00'), +tw('2027-01-03T12:59:00')), 2 * 3600_000 + 59 * 60_000);
});

test('unclaimed after 3 hours is listed; a claimed find is not, and shows its lane', async () => {
  const db = await findDb();
  await postIncident(db, 'mall', find, tw('2027-01-03T10:00:00'));
  const due = async (at: string) => {
    const r = await listIncidents(db, 'mallsa', undefined, undefined, 'unclaimed_finds', tw(at));
    return r.ok ? r.incidents : [];
  };
  assert.equal((await due('2027-01-03T12:59:00')).length, 0);
  const [item] = await due('2027-01-03T13:00:00');
  const claimed = await claimIncident(db, 'mallsa', item.id, tw('2027-01-03T13:05:00'), 'PG1');
  assert.equal(claimed.ok && claimed.incident.claimedBy, 'mallsa:PG1');
  assert.equal((await due('2027-01-03T14:00:00')).length, 0);
});

test('an incident claim ignores the lane', async () => {
  const db = await findDb();
  await postIncident(db, 'health', GOOD, T0);
  const r = await listIncidents(db, 'hsa');
  const claimed = await claimIncident(db, 'hsa', r.ok ? r.incidents[0].id : 0, T0, 'PG1');
  assert.equal(claimed.ok && claimed.incident.claimedBy, 'hsa');
});
