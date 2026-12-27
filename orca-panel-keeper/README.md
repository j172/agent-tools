# orca-panel-keeper

Keeps the plug-in panels of the [Orca](https://github.com/stablyai/orca) desktop app alive on a PC where many agent sessions run at once. Windows, PowerShell 7, no dependencies.

## The problem

Orca checks an open plug-in panel for a sign of life every few seconds. If the answer is late, the panel is paused and stays paused until somebody opens it again. When tests and builds of many sessions fill all cores, a healthy panel answers too late, so a status board goes dark exactly when it is needed. We saw this on Orca 1.4.315 to 1.4.321; the numbers in Orca may change.

## What it does

- raises Orca's own processes to `AboveNormal`
- lowers the agent sessions, and everything they start, to `BelowNormal`
- repeats every 90 seconds, because a restarted session comes back with normal priority

It changes priorities only. It stops nothing, starts nothing and reads no files. The sessions lose hardly any speed: lower priority matters only while the PC is full.

## Use

```powershell
pwsh -File orca-panel-keeper.ps1 -Once -DryRun   # see what would change
pwsh -File orca-panel-keeper.ps1                 # keep running, for example in a terminal tab of Orca
```

`-SessionPattern` picks the sessions by command line. The default takes every Claude Code session that was started with `--name`; sessions without a name stay untouched. `-SessionProcess` and `-AppProcess` make it usable for other agents and apps.

A paused panel does not wake up by itself: open it once with `orca plugin open <plugin-key>`.

## Undo

End the script. Priorities return to normal when the programs restart.

## Test

`node --test orca-panel-keeper/orca-panel-keeper.test.mjs` (Windows only, skipped elsewhere). It starts one harmless process of its own and checks that it is lowered, and that a dry run changes nothing.
