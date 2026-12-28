// `orca plugin check` renders the panel once per scenario with a fixed answer.
import { defineCheck } from 'orca/testing'
import { sample } from './sample'

export default defineCheck({
  sample: { requests: { 'status.get': () => sample } },
  noConfig: { requests: { 'status.get': () => ({ ...sample, setup: 'No config file yet.', sites: [], lanes: [], meters: [], inbox: null, jobs: [], errors: [] }) } }
})
