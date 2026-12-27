// Pure helpers and the config file only: tests never run the configured commands.
import { assert, test } from 'orca/testing'
import { writeFileSync, mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expandHome, loadConfig } from './config'
import { agentStates, answerWithin, atPath, countDeploys, countQueue, itemsAt, localTime, meterFromLog, metersFromJson, parseInbox, parseJob, asSnapshot, run, snapshot } from './worker'

const temp = (name: string, text: string) => {
  const file = join(tmpdir(), 'status-board-test-' + process.pid + '-' + name)
  writeFileSync(file, text)
  return file
}
const example = loadConfig(new URL('../config.example.json', import.meta.url).pathname.replace(/^\/(\w:)/, '$1'))

test('the example config is valid and its patterns compile and match', () => {
  assert.ok('config' in example)
  if (!('config' in example)) return
  const c = example.config
  const d = c.sites![0].deploys!
  assert.equal(d.type, 'log')
  if (d.type === 'log') assert.equal(countDeploys('2030-01-15T09:00:00Z [shop] release ok', d.pattern, '2030-01-15', 0), 1)
  assert.deepEqual(countQueue('- [ ] a\n- [!] b\n- [!] c -> parked\n- [x] d', c.lanes!.readyPattern!, c.lanes!.failedPattern!, c.lanes!.ignoreFailedPattern), { ready: 1, failed: 1 })
  const i = c.inbox!
  const got = parseInbox('2030-01-15T08:10:00 NEW weekly report\n2030-01-15T08:20:00 watch ERROR x', i.newPattern, i.errorPattern, '2030-01-14T00:00:00')
  assert.deepEqual(got, { lastNew: { at: '01-15 08:10', text: 'weekly report' }, lastErrorAt: '01-15 08:20', unhandled: 1 })
})

test('a missing or broken config gives a sentence, not an error', async () => {
  assert.ok('problem' in loadConfig(join(tmpdir(), 'does-not-exist.json')))
  assert.ok('problem' in loadConfig(temp('broken.json', '{')))
  const s = await snapshot(join(tmpdir(), 'does-not-exist.json'))
  assert.ok(s.setup)
  assert.deepEqual(s.sites, [])
})

test('a snapshot from files only shows what is configured', async () => {
  const queue = temp('queue.md', '- [ ] one\n- [ ] two\n')
  const log = temp('run.log', 'x weekly=10%\ny weekly=12%\n')
  const file = temp('config.json', JSON.stringify({ lanes: { items: [{ name: 'dev-1', queueFile: queue }] }, usage: [{ name: 'Runner', log: { file: log, pattern: 'weekly=(\\d+)%' } }] }))
  const s = await snapshot(file)
  assert.equal(s.setup, null)
  assert.deepEqual(s.lanes, [{ name: 'dev-1', group: '', role: '', ready: 2, failed: 0 }])
  assert.deepEqual(s.meters, [{ name: 'Runner', usedPercent: 12, resetsAt: '' }])
  assert.deepEqual([s.sites, s.inbox, s.jobs, s.errors], [[], null, [], []])
})

test('home folder and local time', () => {
  assert.equal(expandHome('~/a', '/h'), join('/h', 'a'))
  assert.equal(expandHome('/x/~y', '/h'), '/x/~y')
  assert.equal(localTime(new Date('2030-01-15T23:45:00Z'), 8), '2030-01-16 07:45')
})

test('nested usage items carry their parents and turn remaining into used', () => {
  const data = { groups: [{ name: 'A', buckets: [{ window: 'week', remaining_fraction: 0.25 }] }] }
  assert.equal(itemsAt(data, 'groups[].buckets[]').length, 1)
  assert.equal(atPath(data, 'nothing.here'), undefined)
  const got = metersFromJson({ name: 'Pool', itemsPath: 'groups[].buckets[]', labelPaths: ['name', 'window'], percentPath: 'remaining_fraction', percentScale: 100, percentKind: 'remaining' }, data)
  assert.deepEqual(got, [{ name: 'Pool: A week', usedPercent: 75, resetsAt: '' }])
  assert.equal(meterFromLog('x', 'nothing', 'weekly=(\\d+)%'), null)
})

test('a job is stale after its hours', () => {
  const re = '^(\\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d)\\s+(.*)$'
  const now = Date.parse('2030-01-15T05:00:00Z')
  assert.equal(parseJob('j', '2030-01-15 03:00 done', re, 48, now, 0).stale, false)
  assert.equal(parseJob('j', '2030-01-10 03:00 done', re, 48, now, 0).stale, true)
  assert.equal(parseJob('j', '', re, 48, now, 0).lastRunAt, null)
})

test('the agent list gives open and working titles', () => {
  const a = { command: [], itemsPath: 'result.agents', titlePath: 'title', statePath: 'state', workingValue: 'working', stripTitlePattern: ' \\(x\\)$' }
  const m = agentStates(JSON.stringify({ result: { agents: [{ title: 'a', state: 'working' }, { title: 'b (x)', state: 'done' }, {}] } }), a)
  assert.deepEqual([...m], [['a', true], ['b', false]])
  assert.throws(() => agentStates('{"error":1}', a))
})

test('a slow snapshot is answered with the fallback and a missing or damaged cache is null', async () => {
  assert.equal(await answerWithin(new Promise<string>(() => undefined), 30, () => 'loading'), 'loading')
  assert.equal(await answerWithin(Promise.resolve('real'), 1000, () => 'loading'), 'real')
  assert.equal(asSnapshot(null), null)
  assert.equal(asSnapshot({ at: 'x', sites: 1 }), null)
  const good = { at: 'x', sites: [], lanes: [], meters: [], jobs: [], errors: [] }
  assert.equal(asSnapshot(good), good)
})

test('an argument with > stays one argument and writes no file', async () => {
  const name = join(tmpdir(), 'board-must-not-exist-' + Date.now())
  const arg = 'a>' + name + '|c&d'
  assert.equal(await run(['node', '-e', 'process.stdout.write(process.argv[1])', arg]), arg)
  assert.equal(existsSync(name), false)
})

test('on Windows a batch file still starts, and refuses what cmd.exe would read', async () => {
  if (process.platform !== 'win32') return
  const dir = mkdtempSync(join(tmpdir(), 'board-'))
  writeFileSync(join(dir, 'boardecho.cmd'), '@echo %1\r\n')
  const path = process.env.PATH
  process.env.PATH = dir + ';' + path
  try {
    assert.equal((await run([join(dir, 'boardecho.cmd'), 'plain'])).trim(), 'plain')
    assert.equal((await run(['boardecho', 'plain'])).trim(), 'plain')
    for (const bad of ['a>b', 'a&b', 'a|b', '%X%', 'a^b', 'a!b', 'a"b', '(a)', 'a\nb']) {
      await assert.rejects(run(['boardecho', bad]), /batch file cannot be given/)
    }
  } finally {
    process.env.PATH = path
    rmSync(dir, { recursive: true, force: true })
  }
})
