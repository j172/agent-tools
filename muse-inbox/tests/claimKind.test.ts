// claim_task({ kind }): a job takes its own kind and leaves the others alone (mall HSA2 MUST, 12-26).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { claimTask } from '../src/core.ts';
import { handleRpc } from '../src/mcp.ts';
import { T0, later, memDb } from './helpers.ts';

const add = (db: ReturnType<typeof memDb>, kind: string, over: Record<string, unknown> = {}) => {
  const row = { from_id: 'muse', to_id: 'mall', kind, payload: '{}', status: 'pending', created_at: T0.toISOString(), attempts: 0, lease_until: null, ...over };
  const names = Object.keys(row);
  return db.run(`INSERT INTO tasks (${names.join(',')}) VALUES (${names.map(() => '?').join(',')})`, Object.values(row));
};
const rows = (db: ReturnType<typeof memDb>) => db.all<{ id: number; kind: string; status: string; attempts: number; lease_until: string | null; result: string | null }>('SELECT id, kind, status, attempts, lease_until, result FROM tasks ORDER BY id');

test('with a kind the older tasks of other kinds are passed over and stay exactly as they were', async () => {
  const db = memDb();
  await add(db, 'product_new');
  // one whose leases are used up: a claim without kind would close it, a claim for another kind must not
  await add(db, 'product_new', { status: 'claimed', attempts: 3, lease_until: T0.toISOString() });
  await add(db, 'stock_update');
  const before = (await rows(db)).slice(0, 2);
  const got = await claimTask(db, 'mall', later(60), 600, 'stock_update');
  assert.equal(got.ok && got.task?.kind, 'stock_update');
  assert.deepEqual((await rows(db)).slice(0, 2), before);
  const none = await claimTask(db, 'mall', later(61), 600, 'stock_update');
  assert.equal(none.ok && none.task, null);
  assert.deepEqual((await rows(db)).slice(0, 2), before);
});

test('over MCP: tools/list offers kind, and tools/call passes it on', async () => {
  const db = memDb();
  await add(db, 'product_new');
  await add(db, 'stock_update');
  const rpc = async (method: string, params?: Record<string, unknown>) => ((await handleRpc(db, 'mall', { jsonrpc: '2.0', id: 1, method, params }, T0, 600)) as { result: Record<string, unknown> }).result;
  const tools = (await rpc('tools/list')).tools as { name: string; inputSchema: { properties: Record<string, unknown> } }[];
  assert.ok('kind' in tools.find((t) => t.name === 'claim_task')!.inputSchema.properties);
  const reply = (await rpc('tools/call', { name: 'claim_task', arguments: { kind: 'stock_update' } })).content as { text: string }[];
  assert.equal(JSON.parse(reply[0].text).task.kind, 'stock_update');
});

test('without a kind nothing changes: the oldest task of any kind', async () => {
  for (const kind of [undefined, null]) {
    const db = memDb();
    await add(db, 'product_new');
    await add(db, 'stock_update');
    const got = await claimTask(db, 'mall', T0, 600, kind);
    assert.equal(got.ok && got.task?.kind, 'product_new');
  }
});

test('an unknown kind is an error, not an empty inbox, and nothing is claimed', async () => {
  const db = memDb();
  await add(db, 'stock_update');
  for (const kind of ['stock-update', '', 'toString', 5]) {
    const got = await claimTask(db, 'mall', T0, 600, kind);
    assert.equal(!got.ok && got.error, 'unknown_kind', String(kind));
  }
  assert.equal((await rows(db))[0].status, 'pending');
});
