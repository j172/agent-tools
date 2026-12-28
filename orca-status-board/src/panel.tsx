// No build step: Orca strips the types and compiles the JSX when the panel loads.
// A part whose source is not configured is not shown.
import {
  atom, Badge, Box, Callout, Collapsible, Grid, Heading, IconButton, plugin, Progress, read, set,
  Stack, Text, type PanelContext, type Tone
} from 'orca'
import type { Inbox, Job, Lane, Meter, SiteStatus, Snapshot } from './protocol'

const snap = atom<Snapshot | null>(null)
const busy = atom(false)
const failed = atom<string | null>(null)

async function refresh(retry = true): Promise<void> {
  set(busy, true)
  try {
    const next = await plugin.request('status.get', undefined, { timeoutMs: 90000 })
    set(snap, next)
    if (next.at === '') setTimeout(() => void refresh(), 30000) // the worker is still collecting its first one
    set(failed, null)
  } catch (e) {
    set(failed, String(e))
    if (retry) setTimeout(() => void refresh(false), 5000) // the worker may have just restarted
  } finally {
    set(busy, false)
  }
}

export function setup(ctx: PanelContext): void {
  void refresh()
  const t = setInterval(() => void refresh(), 5 * 60 * 1000)
  ctx.subscriptions.push({ dispose: () => clearInterval(t) })
}

const num = (v: number | null) => (v === null ? '?' : String(v))
const usedTone = (used: number): Tone => (used >= 90 ? 'danger' : used >= 70 ? 'warning' : 'success')

function SiteCard(props: { site: SiteStatus; cap: number }) {
  const { name, deploysToday: d, openPrs } = props.site
  return (
    <Box border="accent" radius="lg" padding="sm" gap="xs">
      <Text size="sm" weight="semibold">{name}</Text>
      {d === undefined ? null : (
        <Stack gap="xs">
          <Box direction="row" align="end" gap="xs">
            <Heading level={1}>{num(d)}</Heading>
            <Text size="xs" muted>{'/ ' + props.cap + ' deploys'}</Text>
          </Box>
          <Progress label={name + ' deploys today'} labelHidden value={d === null ? 0 : Math.min(100, (d / props.cap) * 100)} />
          {d !== null && d >= props.cap ? <Badge tone="danger">limit reached</Badge> : null}
        </Stack>
      )}
      {openPrs === undefined ? null : <Badge tone="neutral">{'Open PRs ' + num(openPrs)}</Badge>}
    </Box>
  )
}

function MeterCard(props: { m: Meter }) {
  const { name, usedPercent, resetsAt } = props.m
  if (usedPercent === null) return <Text size="sm" muted>{name + ': not readable'}</Text>
  const tone = usedTone(usedPercent)
  return (
    <Box border={tone} radius="md" padding="sm" background={tone} gap="xs">
      <Box direction="row" justify="between" align="center">
        <Text size="sm" weight="semibold">{name}</Text>
        <Badge tone={tone}>{usedPercent + '% used'}</Badge>
      </Box>
      <Progress label={name} labelHidden value={usedPercent} />
      {resetsAt ? <Text size="xs" muted>{'Resets ' + resetsAt}</Text> : null}
    </Box>
  )
}

/** green = working, red = has work but is stopped, grey = idle or nothing queued */
function LaneChip(props: { l: Lane }) {
  const { name, ready, failed: bad, running, busy: working } = props.l
  const idle = running === true && working === false
  const tone: Tone = idle ? 'neutral' : running ? 'success' : running === false && (ready ?? 0) > 0 ? 'danger' : 'neutral'
  return (
    <Box border={tone} radius="md" padding="sm" background={tone} gap="xs">
      <Box direction="row" justify="between" align="center">
        <Text size="sm" weight="semibold">{name}</Text>
        {running === undefined ? null : (
          <Text size="xs" tone={tone}>{running === null ? '?' : idle ? '○ idle' : working ? '● working' : running ? '● running' : '○ stopped'}</Text>
        )}
      </Box>
      {ready === undefined ? null : (
        <Box direction="row" gap="xs" wrap>
          <Badge tone="accent">{'To do ' + ready}</Badge>
          <Badge tone={(bad ?? 0) > 0 ? 'warning' : 'neutral'}>{'Failed ' + bad}</Badge>
        </Box>
      )}
    </Box>
  )
}

/** Lanes by group (in the order the config names them), then by role, then by name in counting order. */
export function laneGroups(lanes: Lane[]): { group: string; roles: { role: string; lanes: Lane[] }[] }[] {
  const unique = (values: string[]) => [...new Set(values)]
  return unique(lanes.map((l) => l.group)).map((group) => {
    const own = lanes.filter((l) => l.group === group)
    return {
      group,
      roles: unique(own.map((l) => l.role)).map((role) => ({
        role,
        lanes: own.filter((l) => l.role === role).sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }))
      }))
    }
  })
}

function InboxCard(props: { i: Inbox }) {
  const i = props.i
  const pending = i.unhandled ?? 0
  const tone: Tone = i.watcherRunning === false ? 'danger' : pending > 0 ? 'warning' : 'success'
  return (
    <Box border={tone} radius="md" padding="sm" background={tone} gap="xs">
      <Box direction="row" justify="between" align="center">
        <Text size="sm" weight="semibold">{i.name}</Text>
        {i.watcherRunning === undefined ? null : (
          <Badge tone={tone}>{i.watcherRunning === null ? 'watcher ?' : i.watcherRunning ? '● watching' : '○ watcher stopped'}</Badge>
        )}
      </Box>
      <Text size="xs">{i.lastNew ? 'Last new ' + i.lastNew.at + ' ' + i.lastNew.text : 'Nothing received yet'}</Text>
      <Box direction="row" gap="xs" wrap>
        {i.unhandled === null ? null : <Badge tone={pending > 0 ? 'warning' : 'neutral'}>{'Unhandled ' + pending}</Badge>}
        {i.lastErrorAt ? <Badge tone="neutral">{'Last error ' + i.lastErrorAt}</Badge> : null}
      </Box>
    </Box>
  )
}

function JobCard(props: { j: Job }) {
  const j = props.j
  const tone: Tone = j.stale ? 'danger' : 'success'
  return (
    <Box border={tone} radius="md" padding="sm" background={tone} gap="xs">
      <Box direction="row" justify="between" align="center">
        <Text size="sm" weight="semibold">{j.name}</Text>
        <Badge tone={tone}>{j.stale ? '○ overdue' : '● on time'}</Badge>
      </Box>
      <Text size="xs">{j.lastRunAt ? 'Last run ' + j.lastRunAt + (j.detail ? ': ' + j.detail : '') : 'No run recorded'}</Text>
    </Box>
  )
}

export default function Panel() {
  const s = read(snap)
  const loading = read(busy)
  const stopped = s ? s.lanes.filter((l) => (l.ready ?? 0) > 0 && l.running === false).map((l) => l.name) : []
  return (
    <Stack gap="md">
      <Box direction="row" justify="between" align="center">
        <Stack gap="none">
          <Heading level={2}>{s?.title ?? 'Status board'}</Heading>
          <Text size="xs" muted>{s && s.at ? 'Updated ' + s.at : 'Reading'}</Text>
        </Stack>
        <IconButton icon="refresh" label={loading ? 'Refreshing' : 'Refresh'} variant="ghost" disabled={loading} onPress={() => refresh()} />
      </Box>

      {s === null ? (
        read(failed) !== null && !loading ? (
          <Callout tone="danger" title="Could not read">Press refresh to try again.</Callout>
        ) : <Text muted>Reading…</Text>
      ) : s.setup !== null ? (
        <Callout tone="warning" title="Set up the board">{s.setup}</Callout>
      ) : (
        <Stack gap="md">
          {s.sites.length === 0 ? null : (
            <Stack gap="sm">
              <Heading level={3}>Sites</Heading>
              <Grid columns={3} gap="sm">{s.sites.map((x) => <SiteCard site={x} cap={s.deployCap} />)}</Grid>
            </Stack>
          )}
          {s.meters.length === 0 ? null : (
            <Stack gap="sm">
              <Heading level={3}>Usage</Heading>
              <Box gap="sm">{s.meters.map((m) => <MeterCard m={m} />)}</Box>
            </Stack>
          )}
          {s.inbox ? <InboxCard i={s.inbox} /> : null}
          {s.jobs.length === 0 ? null : (
            <Stack gap="sm">
              <Heading level={3}>Jobs</Heading>
              {s.jobs.map((j) => <JobCard j={j} />)}
            </Stack>
          )}
          {s.lanes.length === 0 ? null : (
            <Stack gap="sm">
              <Heading level={3}>Lanes</Heading>
              {stopped.length > 0 ? <Callout tone="warning" title="Work waiting, not running">{stopped.join(', ')}</Callout> : null}
              {laneGroups(s.lanes).map((g) => (
                <Box border="neutral" radius="lg" padding="sm" gap="sm">
                  {g.group ? <Text size="sm" weight="semibold">{g.group}</Text> : null}
                  {g.roles.map((r) => (
                    <Stack gap="xs">
                      {r.role ? <Text size="xs" muted>{r.role}</Text> : null}
                      <Grid columns={2} gap="sm">{r.lanes.map((l) => <LaneChip l={l} />)}</Grid>
                    </Stack>
                  ))}
                </Box>
              ))}
            </Stack>
          )}
          {s.errors.length > 0 ? (
            <Collapsible title={'Not readable: ' + s.errors.length}>
              <Stack gap="xs">{s.errors.map((e) => <Text muted size="xs">{e}</Text>)}</Stack>
            </Collapsible>
          ) : null}
        </Stack>
      )}
    </Stack>
  )
}
