// Status board worker: a read-only snapshot built from the config file.
// Runs only the commands the config names and reads only the files it names; writes only to the plugin's own Orca storage.
import type { OrcaWorkerApi } from 'orca/worker'
import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { configPath, expandHome, loadConfig, type Config } from './config'
import type { Inbox, Job, Lane, Meter, SiteStatus, Snapshot } from './protocol'

/** A command this plugin will not start; the message is shown on the panel. */
class Refused extends Error {}
const why = (e: unknown): string => (e instanceof Refused ? ' (' + e.message + ')' : '')

/** Runs a configured command without a shell; "~/" arguments are expanded. */
export function run(command: string[], timeoutMs = 20000): Promise<string> {
  const [cmd, ...args] = command.map((a) => expandHome(a))
  const options = { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8' as const }
  return new Promise((resolve, reject) => {
    const finish = (err: Error | null, stdout: string) => (err ? reject(err) : resolve(stdout))
    // Windows runs batch files only through cmd.exe, which reads these characters itself: refuse them there.
    const viaCmd = () => {
      if ([cmd, ...args].some((a) => /[&|<>^%!"()\r\n]/.test(a))) {
        reject(new Refused('a batch file cannot be given & | < > ^ % ! " ( ) or line breaks'))
      } else execFile('cmd.exe', ['/d', '/c', cmd, ...args], options, finish)
    }
    if (process.platform !== 'win32') execFile(cmd, args, options, finish)
    else if (/\.(cmd|bat)$/i.test(cmd)) viaCmd()
    // Only "not found" falls back, so a command that fails is never run twice.
    else execFile(cmd, args, options, (err, stdout) => ((err?.code as unknown) === 'ENOENT' ? viaCmd() : finish(err, stdout)))
  })
}

const read = (file: string): string => readFileSync(expandHome(file), 'utf8').replace(/^\uFEFF/, '')

/** "YYYY-MM-DD HH:mm" at the configured offset from UTC. */
export function localTime(d: Date, offsetHours: number): string {
  const t = new Date(d.getTime() + offsetHours * 3600 * 1000).toISOString()
  return t.slice(0, 10) + ' ' + t.slice(11, 16)
}

/** Lines whose first captured group is a timestamp that falls on the given local date. */
export function countDeploys(logText: string, pattern: string, date: string, offsetHours: number): number {
  const re = new RegExp(pattern)
  let n = 0
  for (const line of logText.split(/\r?\n/)) {
    const d = new Date(re.exec(line)?.[1] ?? '')
    if (!Number.isNaN(d.getTime()) && localTime(d, offsetHours).startsWith(date)) n++
  }
  return n
}

export function countQueue(text: string, ready: string, failed: string, ignore?: string): { ready: number; failed: number } {
  const [r, f, i] = [new RegExp(ready), new RegExp(failed), ignore ? new RegExp(ignore, 'i') : null]
  const lines = text.split(/\r?\n/)
  return { ready: lines.filter((l) => r.test(l)).length, failed: lines.filter((l) => f.test(l) && !i?.test(l)).length }
}

/** The value at "a.b.c"; undefined when any step is missing. */
export function atPath(value: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((v, key) => (v !== null && typeof v === 'object' ? (v as Record<string, unknown>)[key] : undefined), value)
}

/** All items at a path like "groups[].buckets[]"; each item also carries its parents' plain fields. */
export function itemsAt(value: unknown, path: string): Record<string, unknown>[] {
  let items: Record<string, unknown>[] = [(value ?? {}) as Record<string, unknown>]
  for (const step of path.split('[]').map((s) => s.replace(/^\./, '')).filter(Boolean)) {
    items = items.flatMap((parent) => {
      const list = atPath(parent, step)
      return Array.isArray(list) ? list.map((child) => ({ ...parent, ...(child as Record<string, unknown>) })) : []
    })
  }
  return items
}

const clamp = (n: number) => Math.max(0, Math.min(100, Math.round(n)))

/** Turns one usage command's JSON into meters. */
export function metersFromJson(source: NonNullable<Config['usage']>[number], data: unknown): Meter[] {
  const items = source.itemsPath ? itemsAt(data, source.itemsPath) : [data as Record<string, unknown>]
  return items.map((item) => {
    const raw = atPath(item, source.percentPath ?? 'usedPercent')
    const percent = typeof raw === 'number' ? raw * (source.percentScale ?? 1) : null
    const extra = (source.labelPaths ?? []).map((p) => atPath(item, p)).filter((v) => v !== undefined).join(' ')
    const resets = source.resetsPath ? atPath(item, source.resetsPath) : undefined
    return {
      name: extra ? source.name + ': ' + extra : source.name,
      usedPercent: percent === null ? null : clamp(source.percentKind === 'remaining' ? 100 - percent : percent),
      resetsAt: typeof resets === 'string' ? resets : ''
    }
  })
}

/** The last line of a log that matches; group 1 is the percentage, group 2 (optional) the reset time. */
export function meterFromLog(name: string, text: string, pattern: string): Meter | null {
  const re = new RegExp(pattern)
  const lines = text.split(/\r?\n/)
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = re.exec(lines[i])
    if (m) return { name, usedPercent: clamp(Number(m[1])), resetsAt: m[2] ?? '' }
  }
  return null
}

const short = (stamp: string) => stamp.slice(5, 16).replace('T', ' ')

/** newPattern: group 1 time, group 2 the rest. errorPattern: group 1 time. lastSeen: a time in the log's own format. */
export function parseInbox(text: string, newPattern: string, errorPattern: string | undefined, lastSeen: string | null): Omit<Inbox, 'name' | 'watcherRunning'> {
  const [fresh, error] = [new RegExp(newPattern), errorPattern ? new RegExp(errorPattern) : null]
  let lastNew: Inbox['lastNew'] = null
  let lastErrorAt: string | null = null
  let unhandled = 0
  for (const line of text.split(/\r?\n/)) {
    const m = fresh.exec(line)
    if (m) {
      lastNew = { at: short(m[1] ?? ''), text: (m[2] ?? '').trim() }
      if (lastSeen !== null && (m[1] ?? '') > lastSeen) unhandled++
      continue
    }
    const e = error?.exec(line)
    if (e) lastErrorAt = short(e[1] ?? '')
  }
  return { lastNew, lastErrorAt, unhandled: lastSeen === null ? null : unhandled }
}

/** The last matching line of a job log: group 1 "YYYY-MM-DD HH:mm" at the configured offset, group 2 free text. */
export function parseJob(name: string, text: string, pattern: string, staleHours: number, nowMs: number, offsetHours: number): Job {
  const re = new RegExp(pattern)
  const lines = text.split(/\r?\n/)
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = re.exec(lines[i])
    if (!m) continue
    const ms = Date.parse((m[1] ?? '').replace(' ', 'T') + 'Z') - offsetHours * 3600 * 1000
    return { name, lastRunAt: m[1] ?? null, detail: (m[2] ?? '').replace(/\t/g, ' ').trim(), stale: Number.isNaN(ms) || nowMs - ms > staleHours * 3600 * 1000 }
  }
  return { name, lastRunAt: null, detail: '', stale: true }
}

/** Open sessions from the agent list: title -> working right now. Throws when the answer is not that list. */
export function agentStates(json: string, a: NonNullable<NonNullable<Config['lanes']>['agentList']>): Map<string, boolean> {
  const list = atPath(JSON.parse(json), a.itemsPath)
  if (!Array.isArray(list)) throw new Error('no agent list')
  const strip = a.stripTitlePattern ? new RegExp(a.stripTitlePattern) : null
  const map = new Map<string, boolean>()
  for (const item of list) {
    let title = String(atPath(item, a.titlePath) ?? '')
    if (strip) title = title.replace(strip, '')
    if (title) map.set(title, map.get(title) === true || atPath(item, a.statePath) === a.workingValue)
  }
  return map
}

async function sites(config: Config, date: string, offset: number, errors: string[]): Promise<SiteStatus[]> {
  return Promise.all((config.sites ?? []).map(async (site) => {
    const out: SiteStatus = { name: site.name }
    if (site.repo) {
      try {
        out.openPrs = Number((await run(['gh', 'pr', 'list', '-R', site.repo, '--state', 'open', '--limit', '200', '--json', 'number', '-q', 'length'])).trim())
      } catch (e) { out.openPrs = null; errors.push(site.name + ': open pull requests could not be read' + why(e)) }
    }
    const d = site.deploys
    if (!d) return out
    try {
      if (d.type === 'log') {
        const found = d.files.filter((f) => existsSync(expandHome(f)))
        if (found.length === 0) throw new Error('no log file')
        out.deploysToday = countDeploys(found.map(read).join('\n'), d.pattern, date, offset)
      } else {
        if (!site.repo) throw new Error('gh-workflow needs repo')
        const rows = JSON.parse(await run(['gh', 'run', 'list', '-R', site.repo, '--workflow', d.workflow, '--limit', '30', '--json', 'createdAt,conclusion'])) as { createdAt: string; conclusion: string }[]
        out.deploysToday = rows.filter((r) => r.conclusion === 'success' && localTime(new Date(r.createdAt), offset).startsWith(date)).length
      }
    } catch (e) { out.deploysToday = null; errors.push(site.name + ': deploys could not be read' + why(e)) }
    return out
  }))
}

async function processLines(config: Config, errors: string[]): Promise<string | null> {
  if (!config.processList) return null
  try {
    return await run(config.processList.command)
  } catch (e) {
    errors.push('process list could not be read' + why(e))
    return null
  }
}

async function lanes(config: Config, processes: string | null, errors: string[]): Promise<Lane[]> {
  const c = config.lanes
  if (!c) return []
  let states: Map<string, boolean> | null = null
  if (c.agentList) {
    try { states = agentStates(await run(c.agentList.command, 15000), c.agentList) }
    catch (e) { errors.push('agent list could not be read' + why(e)) }
  }
  const lanePattern = config.processList?.lanePattern
  const byProcess = processes !== null && lanePattern
    ? new Set([...processes.matchAll(new RegExp(lanePattern, 'g'))].map((m) => m[1]))
    : null
  return c.items.map((item) => {
    const lane: Lane = { name: item.name, group: item.group ?? '', role: item.role ?? '' }
    if (item.queueFile) {
      try {
        // No queue file yet means nothing is queued; the lane itself stays visible.
        const text = existsSync(expandHome(item.queueFile)) ? read(item.queueFile) : ''
        Object.assign(lane, countQueue(text, c.readyPattern ?? '^\\s*- \\[ \\]', c.failedPattern ?? '^\\s*- \\[!\\]', c.ignoreFailedPattern))
      } catch { errors.push(item.name + ': queue file could not be read') }
    }
    if (c.agentList || lanePattern) {
      if (states) { lane.running = states.has(item.name); lane.busy = states.get(item.name) === true }
      else lane.running = byProcess ? byProcess.has(item.name) : null
    }
    return lane
  })
}

async function meters(config: Config, errors: string[]): Promise<Meter[]> {
  const all = await Promise.all((config.usage ?? []).map(async (source): Promise<Meter[]> => {
    let refused = ''
  try {
      if (source.log) {
        const m = meterFromLog(source.name, read(source.log.file), source.log.pattern)
        if (m) return [m]
      } else if (source.command) {
        return metersFromJson(source, JSON.parse(await run(source.command)))
      } else return []
    } catch (e) { refused = why(e) /* reported below */ }
    errors.push(source.name + ': usage could not be read' + refused)
    return [{ name: source.name, usedPercent: null, resetsAt: '' }]
  }))
  return all.flat()
}

function inbox(config: Config, processes: string | null, errors: string[]): Inbox | null {
  const c = config.inbox
  if (!c) return null
  const name = c.name ?? 'Inbox'
  try {
    const seen = c.seenFile && existsSync(expandHome(c.seenFile)) ? read(c.seenFile).trim().slice(0, 19) : null
    const out: Inbox = { name, ...parseInbox(read(c.logFile), c.newPattern, c.errorPattern, seen) }
    if (c.watcherPattern) out.watcherRunning = processes === null ? null : new RegExp(c.watcherPattern).test(processes)
    return out
  } catch {
    errors.push(name + ': log could not be read')
    return null
  }
}

function jobs(config: Config, nowMs: number, offset: number, errors: string[]): Job[] {
  return (config.jobs ?? []).flatMap((j) => {
    try { return [parseJob(j.name, read(j.logFile), j.pattern, j.staleHours ?? 48, nowMs, offset)] }
    catch { errors.push(j.name + ': log could not be read'); return [] }
  })
}

const empty = (setup: string | null, errors: string[] = []): Snapshot => ({
  at: localTime(new Date(), 0), title: 'Status board', deployCap: 4, setup, sites: [], lanes: [], meters: [], inbox: null, jobs: [], errors
})

export async function snapshot(file = configPath()): Promise<Snapshot> {
  const loaded = loadConfig(file)
  if ('problem' in loaded) return empty(loaded.problem)
  const config = loaded.config
  const errors: string[] = []
  const offset = config.utcOffsetHours ?? 0
  const now = localTime(new Date(), offset)
  const processes = await processLines(config, errors)
  const [siteList, laneList, meterList] = await Promise.all([
    sites(config, now.slice(0, 10), offset, errors), lanes(config, processes, errors), meters(config, errors)
  ])
  return {
    at: now, title: config.title ?? 'Status board', deployCap: config.deployCapPerDay ?? 4, setup: null,
    sites: siteList, lanes: laneList, meters: meterList,
    inbox: inbox(config, processes, errors), jobs: jobs(config, Date.now(), offset, errors), errors
  }
}

// A full snapshot can take longer than the panel's request timeout, so the worker keeps the last one
// (in memory and in the plugin's own storage, because Orca stops idle workers) and refreshes it in the background.
const CACHE_KEY = 'snapshot'
const FIRST_ANSWER_MS = 8000

/** The stored snapshot, or null when there is none or it is damaged. */
export function asSnapshot(value: unknown): Snapshot | null {
  const s = value as Snapshot | null
  return typeof s?.at === 'string' && [s.sites, s.lanes, s.meters, s.jobs, s.errors].every(Array.isArray) ? s : null
}

/** The result of p, or the fallback when p takes longer than ms or fails. */
export function answerWithin<T>(p: Promise<T>, ms: number, fallback: () => T): Promise<T> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(fallback()), ms)
    p.then((v) => { clearTimeout(t); resolve(v) }, () => { clearTimeout(t); resolve(fallback()) })
  })
}

export default function activate(orca: OrcaWorkerApi): void {
  let cached: Snapshot | null = null
  const loaded = orca.storage.get(CACHE_KEY).then((v) => { cached ??= asSnapshot(v) }).catch(() => undefined)
  let inflight: Promise<Snapshot> | null = null
  const refresh = (): Promise<Snapshot> => {
    inflight ??= snapshot().then((s) => {
      cached = s
      // A failed write is not an error: the memory copy still works.
      orca.storage.set(CACHE_KEY, JSON.parse(JSON.stringify(s))).catch(() => undefined)
      return s
    }).finally(() => { inflight = null })
    return inflight
  }
  const quiet = () => void refresh().catch(() => undefined)
  quiet()
  setInterval(quiet, 4 * 60 * 1000)
  orca.panels.handle('status.get', async () => {
    await loaded
    if (cached) { quiet(); return cached }
    return answerWithin(refresh(), FIRST_ANSWER_MS, () => cached ?? { ...empty(null, ['the first snapshot is still being collected']), at: '' })
  })
}
