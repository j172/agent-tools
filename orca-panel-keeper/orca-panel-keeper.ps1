<#
  orca-panel-keeper: keeps the plug-in panels of the Orca desktop app answering while many agent sessions load the PC (Windows, PowerShell 7).

  Orca asks an open plug-in panel for a sign of life every few seconds and pauses it for good when the answer is late.
  With all cores busy the panel is late although nothing is wrong with it. This script changes process priorities only:
    - Orca's own processes            -> AboveNormal
    - agent sessions and everything they start (tests, builds) -> BelowNormal
  It stops nothing and starts nothing. It repeats, because a session that is restarted comes back with normal priority.

  -SessionPattern   regular expression for the command line of the sessions to lower (default: Claude Code sessions started with --name)
  -SessionProcess   process name of such a session
  -AppProcess       process names to raise
  -Seconds          pause between two rounds
  -Once             one round, then end
  -DryRun           say what would change, change nothing
#>
param(
  [string]$SessionPattern = '--name\s+\S+',
  [string]$SessionProcess = 'claude.exe',
  [string[]]$AppProcess = @('Orca', 'orca-terminal-host'),
  [ValidateRange(10, 3600)][int]$Seconds = 90,
  [switch]$Once,
  [switch]$DryRun
)

function Get-SessionTree($processes, [string]$name, [string]$pattern) {
  $children = @{}
  foreach ($p in $processes) { $children[[int]$p.ParentProcessId] += @($p) }
  $queue = [Collections.Generic.Queue[object]]::new()
  foreach ($p in $processes) { if ($p.Name -eq $name -and $p.CommandLine -match $pattern) { $queue.Enqueue($p) } }
  $seen = [Collections.Generic.HashSet[int]]::new()
  while ($queue.Count) {
    $p = $queue.Dequeue()
    if (-not $seen.Add([int]$p.ProcessId)) { continue }
    foreach ($c in $children[[int]$p.ProcessId]) { if ($c) { $queue.Enqueue($c) } }
  }
  return $seen
}

function Set-Priority($process, [string]$class) {
  try {
    if ("$($process.PriorityClass)" -eq $class) { return 0 }
    if (-not $DryRun) { $process.PriorityClass = $class }
    return 1
  } catch { return 0 }   # ended meanwhile, or owned by another user
}

while ($true) {
  $all = Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, Name, CommandLine
  $tree = Get-SessionTree $all $SessionProcess $SessionPattern
  $app = @(Get-Process -Name $AppProcess -ErrorAction SilentlyContinue)
  $appIds = [Collections.Generic.HashSet[int]]::new([int[]]@($app.Id))
  $lowered = 0; $raised = 0
  foreach ($id in $tree) {
    if ($id -eq $PID -or $appIds.Contains($id)) { continue }
    $p = Get-Process -Id $id -ErrorAction SilentlyContinue
    if ($p) { $lowered += Set-Priority $p 'BelowNormal' }
  }
  foreach ($p in $app) { $raised += Set-Priority $p 'AboveNormal' }
  if ($Once -or $lowered -or $raised) {
    "$((Get-Date).ToString('s')) $(if ($DryRun) { 'dry run, ' })sessions and children $($tree.Count), lowered $lowered, app raised $raised"
  }
  if ($Once) { break }
  Start-Sleep -Seconds $Seconds
}
