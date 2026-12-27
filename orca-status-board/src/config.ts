// Everything that differs from one machine or team to another lives in one JSON file.
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export type DeploySource =
  | { type: 'log'; files: string[]; pattern: string }
  | { type: 'gh-workflow'; workflow: string }

export interface Config {
  title?: string
  utcOffsetHours?: number
  deployCapPerDay?: number
  sites?: { name: string; repo?: string; deploys?: DeploySource }[]
  lanes?: {
    items: { name: string; group?: string; role?: string; queueFile?: string }[]
    readyPattern?: string
    failedPattern?: string
    ignoreFailedPattern?: string
    agentList?: {
      command: string[]
      itemsPath: string
      titlePath: string
      statePath: string
      workingValue: string
      stripTitlePattern?: string
    }
  }
  usage?: {
    name: string
    command?: string[]
    log?: { file: string; pattern: string }
    itemsPath?: string
    labelPaths?: string[]
    percentPath?: string
    percentScale?: number
    percentKind?: 'used' | 'remaining'
    resetsPath?: string
  }[]
  inbox?: { name?: string; logFile: string; newPattern: string; errorPattern?: string; seenFile?: string; watcherPattern?: string }
  jobs?: { name: string; logFile: string; pattern: string; staleHours?: number }[]
  processList?: { command: string[]; lanePattern?: string }
}

/** "~/x" means x in the home folder. */
export const expandHome = (p: string, home = homedir()): string => (p === '~' || p.startsWith('~/') ? join(home, p.slice(1)) : p)

export const configPath = (): string => expandHome(process.env.ORCA_STATUS_BOARD_CONFIG || '~/.orca-status-board.json')

/** The config, or a sentence saying what to do. */
export function loadConfig(file: string): { config: Config } | { problem: string } {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return { problem: 'No config file yet. Copy config.example.json to .orca-status-board.json in your home folder and edit it.' }
  }
  try {
    const config = JSON.parse(text.replace(/^\uFEFF/, '')) as Config
    if (config === null || typeof config !== 'object' || Array.isArray(config)) throw new Error('not an object')
    return { config }
  } catch (e) {
    return { problem: 'The config file is not valid JSON: ' + String(e) }
  }
}
