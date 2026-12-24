# orca-status-board

A read-only panel for the [Orca](https://github.com/stablyai/orca) desktop app, for people who run several coding agents at once: deploys today and open pull requests per site, each agent lane's queue and whether it is working, usage meters, an inbox log and the last run of batch jobs.

![The panel, drawn from invented data](picture.svg)

The picture is a drawing made from invented data, not a screenshot; Orca's own styling differs.

## Set up

1. Copy this folder, then check it: `orca plugin validate .`
2. Copy `config.example.json` to `.orca-status-board.json` in your home folder (or point `ORCA_STATUS_BOARD_CONFIG` at another file) and edit it.
3. Load it: `orca plugin dev watch .`

Delete whatever you have no source for. A part that is not configured is not shown.

## Config

| Key | What it feeds | Source |
|---|---|---|
| `title`, `utcOffsetHours`, `deployCapPerDay` | heading, dates and the daily limit | |
| `sites[]` | one card per site | `repo` for open pull requests (`gh`); `deploys` as a log (`pattern` captures an ISO timestamp) or a GitHub workflow |
| `lanes.items[]` | one chip per lane, grouped by `group` and `role` | a queue file; `readyPattern`, `failedPattern`, `ignoreFailedPattern` count its lines |
| `lanes.agentList` | working / running / stopped | a command that prints JSON, and where the title and state are in it |
| `usage[]` | meters | a command that prints JSON (`percentPath`, or `itemsPath` for a list such as `groups[].buckets[]`), or the last matching line of a log |
| `inbox` | newest item, unhandled count | a log; `seenFile` holds the time you have read up to |
| `jobs[]` | last run, and overdue after `staleHours` | a log; `pattern` captures `YYYY-MM-DD HH:mm` and a note |
| `processList` | lanes and the inbox watcher seen as processes | a command that lists command lines |

Patterns are JavaScript regular expressions. A leading `~/` means your home folder, in file names and in command arguments. The `processList` command in the example is for macOS and Linux; on Windows use something like `["pwsh", "-NoProfile", "-Command", "Get-CimInstance Win32_Process | ForEach-Object { $_.CommandLine }"]`.

## What it can do on your machine

The plugin runs as a trusted worker with your user's access. It runs **the commands your config names** (without a shell; on Windows only batch files such as `.cmd` go through `cmd.exe`, and a command for one is refused, with a line on the panel, if it holds `& | < > ^ % ! " ( )` or a line break), runs `gh` for sites with a `repo`, reads the files your config names, and keeps the last snapshot in the plugin's own Orca storage; it writes no file of its own. Treat the config file like a script: only you should be able to change it. Do not point it at files that hold secrets.

## Develop

```sh
orca plugin validate .
orca plugin test .     # tests; they never run your configured commands
orca plugin check .    # renders the panel with invented data
```
