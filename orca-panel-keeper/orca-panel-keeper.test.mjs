import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import os from 'node:os'

const script = fileURLToPath(new URL('./orca-panel-keeper.ps1', import.meta.url))
const win = process.platform === 'win32'
const { PRIORITY_NORMAL, PRIORITY_BELOW_NORMAL } = os.constants.priority

const run = (mark, ...more) => spawnSync('pwsh', ['-NoProfile', '-File', script, '-Once', '-SessionProcess', 'node.exe', '-SessionPattern', mark, '-AppProcess', 'no-such-app', ...more], { encoding: 'utf8', timeout: 60000 })

test('lowers a matching session and its child, a dry run changes nothing', { skip: !win }, async () => {
  const mark = `keeper-test-${process.pid}`
  const code = "const c=require('child_process').spawn(process.execPath,['-e','setTimeout(()=>{},60000)']);console.log(c.pid);setTimeout(()=>{},60000)"
  const parent = spawn(process.execPath, ['-e', code, mark])
  let child
  try {
    child = Number(String(await new Promise((r) => parent.stdout.once('data', r))).trim())
    os.setPriority(parent.pid, PRIORITY_NORMAL)
    os.setPriority(child, PRIORITY_NORMAL)

    const dry = run(mark, '-DryRun')
    assert.match(dry.stdout, /dry run, .*lowered 2, app raised 0/)
    assert.equal(os.getPriority(parent.pid), PRIORITY_NORMAL)

    assert.match(run(mark).stdout, /lowered 2, app raised 0/)
    assert.equal(os.getPriority(parent.pid), PRIORITY_BELOW_NORMAL)
    assert.equal(os.getPriority(child), PRIORITY_BELOW_NORMAL)
    assert.match(run(mark).stdout, /lowered 0, app raised 0/)
  } finally {
    parent.kill()
    if (child) try { process.kill(child) } catch {}
  }
})

test('touches nothing when no session matches', { skip: !win }, () => {
  assert.match(run(`nobody-${process.pid}-x`).stdout, /lowered 0, app raised 0/)
})
