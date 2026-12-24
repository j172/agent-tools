import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import { sample } from './sample'

test('renders the snapshot from the worker', async () => {
  const view = await mount(panel, { host: mockHost({ requests: { 'status.get': () => sample } }) })
  assert.ok(view.find({ text: 'Open PRs 7' }))
  assert.ok(view.find({ text: '42% used' }))
  assert.ok(view.find({ text: 'Unhandled 1' }))
  assert.ok(view.find({ text: 'To do 4' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('a part without a source is not shown', async () => {
  const bare = { ...sample, sites: [], meters: [], inbox: null, jobs: [], lanes: [], errors: [] }
  const view = await mount(panel, { host: mockHost({ requests: { 'status.get': () => bare } }) })
  for (const text of ['Sites', 'Usage', 'Jobs', 'Lanes']) assert.ok(!view.find({ text }), text)
  await view.unmount()
})

test('lanes are grouped by group and role, names in counting order', () => {
  const names = ['dev-10', 'dev-2', 'lead']
  const got = panel.laneGroups(names.map((name) => ({ name, group: 'g', role: name === 'lead' ? 'lead' : 'dev' })))
  assert.deepEqual(got.map((g) => g.roles.map((r) => r.lanes.map((l) => l.name))), [[['dev-2', 'dev-10'], ['lead']]])
})
