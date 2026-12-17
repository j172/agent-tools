# to-tickets project config (copy to PROJECT.md and fill in)

Each project keeps its own filled copy. Never put secrets, tokens or personal data here.

## Paths
- Ticket folder: `.scratch/<feature-slug>/issues/` (or the project's tracker)
- Lane queue files: `<path pattern>`

## Lane tickets
- Executor value that marks a ticket lane-ready: `<value>`
- Allowed directories for new files: `<dir>/, <dir>/`
- Human-only paths (never routed to a lane): `<env and credential files>, <CI workflow folder>, <package manifest and lockfiles>, <hooks folder>`
- Max entries in May change: 5
- Max turns cap: `<number>`

## Commands
- Ticket linter: `<command>`
- Queue helper (runs the linter, then queues): `<command>`
