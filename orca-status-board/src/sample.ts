// Invented data for the check and the panel test. The real worker runs local commands.
import type { Snapshot } from './protocol'

export const sample: Snapshot = {
  at: '2030-01-15 09:30',
  title: 'Status board',
  deployCap: 4,
  setup: null,
  sites: [{ name: 'shop', deploysToday: 2, openPrs: 7 }, { name: 'docs', deploysToday: 4 }, { name: 'api', openPrs: 0 }],
  lanes: [
    { name: 'lead', group: 'shop', role: 'lead', ready: 1, failed: 0, running: true, busy: false },
    { name: 'dev-1', group: 'shop', role: 'dev', ready: 4, failed: 1, running: true, busy: true },
    { name: 'dev-2', group: 'shop', role: 'dev', ready: 3, failed: 0, running: false }
  ],
  meters: [{ name: 'Assistant weekly', usedPercent: 42, resetsAt: 'Monday 00:00' }, { name: 'Model pool', usedPercent: null, resetsAt: '' }],
  inbox: { name: 'Inbox', watcherRunning: true, lastNew: { at: '01-15 08:10', text: 'weekly report' }, lastErrorAt: null, unhandled: 1 },
  jobs: [{ name: 'Nightly batch', lastRunAt: '2030-01-15 03:00', detail: '120 items', stale: false }],
  errors: ['Model pool: usage could not be read']
}
