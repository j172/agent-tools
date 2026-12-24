// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.
export {}

export interface SiteStatus {
  name: string
  /** undefined: no source configured (not shown); null: the source could not be read. */
  deploysToday?: number | null
  openPrs?: number | null
}

export interface Lane {
  name: string
  group: string
  role: string
  ready?: number
  failed?: number
  /** undefined: no way to tell is configured; null: it could not be read now. */
  running?: boolean | null
  busy?: boolean | null
}

export interface Meter {
  name: string
  /** 0 to 100; null when the source could not be read. */
  usedPercent: number | null
  resetsAt: string
}

export interface Inbox {
  name: string
  watcherRunning?: boolean | null
  lastNew: { at: string; text: string } | null
  lastErrorAt: string | null
  /** New lines later than the time in seenFile; null without that file. */
  unhandled: number | null
}

export interface Job {
  name: string
  lastRunAt: string | null
  detail: string
  stale: boolean
}

export interface Snapshot {
  at: string
  title: string
  deployCap: number
  /** Set when there is no usable config file; everything else is then empty. */
  setup: string | null
  sites: SiteStatus[]
  lanes: Lane[]
  meters: Meter[]
  inbox: Inbox | null
  jobs: Job[]
  errors: string[]
}

declare module 'orca' {
  interface PluginRequests {
    /** A snapshot from read-only local commands and files. */
    'status.get': { output: Snapshot }
  }
}
