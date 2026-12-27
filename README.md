# agent-tools

Small, dependency-free skills for AI coding agents. No secrets belong in this repository.

## Contents

| Path | What it is |
|---|---|
| `muse-inbox/` | A task inbox that lets Claude Code hand safe, allow-listed tasks to Meta Muse: a Cloudflare Worker with D1, serving MCP over HTTPS, with every task kind denied unless allow-listed. Moved here from `j172/muse-inbox` with its full history. See `muse-inbox/README.md`; deploy it from that folder with wrangler. |
| `incident-inbox/` | An incident ticket inbox: a Cloudflare Worker with D1 that a site's self-checks and deploy workflow post incidents to, so incident tickets live off the PC. It uses per-sender bearer tokens and is built like muse-inbox. Moved here from `j172/incident-inbox` with its full history. Deploy it from that folder with wrangler. |
| `claude-clean/` | A one-command cleanup of local Claude Code sessions on Windows: it stops orphaned or duplicate claude.exe processes and deletes the transcripts of sessions that have ended, keeping memory. Moved here from `j172/claude-clean` with its full history. See `claude-clean/README.md`. |
| `page-reader/` | Reads one public, script-built web page in a clean, signed-out Chrome and prints its text. It names itself honestly, treats a refusal as final, keeps a local block list and runs one browser at a time. See `page-reader/README.md`. |
| `muse-inbox/` | A task inbox that lets Claude Code hand safe, allow-listed tasks to Meta Muse: a Cloudflare Worker with D1, serving MCP over HTTPS, with every task kind denied unless allow-listed. See `muse-inbox/README.md`; deploy it from that folder with wrangler. |
| `incident-inbox/` | An incident ticket inbox: a Cloudflare Worker with D1 that a site's self-checks and deploy workflow post incidents to, so incident tickets live off the PC. It uses per-sender bearer tokens and is built like muse-inbox. Deploy it from that folder with wrangler. |
| `claude-clean/` | A one-command cleanup of local Claude Code sessions on Windows: it stops orphaned or duplicate claude.exe processes and deletes the transcripts of sessions that have ended, keeping memory. See `claude-clean/README.md`. |
| `orca-panel-keeper/` | Keeps plug-in panels of the Orca desktop app (for example a status board) answering while many agent sessions fill the CPU: a small PowerShell 7 script that raises Orca and lowers the sessions, priorities only. See `orca-panel-keeper/README.md`. |
| `orca-status-board/` | A read-only status panel for the Orca desktop app: deploys and open PRs per site, agent lane queues, usage meters, an inbox log and batch jobs, all from one config file. See `orca-status-board/README.md`. |
| `claude-usage/` | A Claude Code status line that saves the plan usage numbers, and a command that shows them with the Antigravity quota. See `claude-usage/README.md`. |
| `trace-check/` | Counts places in local Claude Code transcripts where a working rule may have been broken (unverified "tests pass", destructive git, env reads and others). Read-only, settings in a config file. See `trace-check/README.md`. |
| `skills/` (other folders) | Canonical copies of shared agent skills with proven licences (mattpocock/skills MIT, plus four MIT/Apache-2.0 skills). Attribution and licence texts are in `skills/THIRD-PARTY-NOTICES.md`. Edit them only here, then re-copy into each project. Skills without a proven licence are kept out of this public repo. |
| `skills/to-tickets/` | A project-neutral skill that breaks a plan into tracer-bullet tickets, with a section on writing tickets for automated patch lanes and a per-project config file. |
| `skills/context-hygiene/SKILL.md` | A project-neutral skill that keeps large tool output (test logs, builds, big files, web pages) out of the context window: full output to a log file, only exit code, totals and failing lines into the context, and a short state snapshot before a compaction or handoff. Nothing to install. |
| `data-finder/` | Search the data.gov.tw dataset catalogue in normal words ([README](data-finder/README.md)). |
| `skills/council/SKILL.md` | A project-neutral skill for reviewing a decision with several independent voices (researcher, logician, contrarian, optional topic expert) and producing consensus, disagreement and a decision. |

## to-tickets skill

`skills/to-tickets/` splits a plan into tracer-bullet tickets and carries the rules for tickets sent to automated patch lanes. Copy the folder into your skills folder, copy `PROJECT.example.md` to `PROJECT.md` and fill it in. Edit it only here, then re-copy.

## council skill

Copy `skills/council/` into the skills folder of your agent tool. Edit it only here, then re-copy; do not edit local copies.

## Syncing skills into a project

`node scripts/sync-skills.mjs --target <project>/.agents/skills` compares every canonical skill in `skills/` with the project's copy and reports `same`, `drift`, `missing` or project-only. It is a dry run and exits 1 when anything is out of sync. Add `--apply` to copy the canonical files over, and `--only a,b` to limit it to some skills. A skill's `PROJECT.md` and skills that exist only in the project are never touched. Tests: `node --test scripts/sync-skills.test.mjs`.

## License

MIT. See `LICENSE`.
