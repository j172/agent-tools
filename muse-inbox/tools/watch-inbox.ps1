# Watch a muse-inbox Worker for NEW tasks addressed to one recipient, and print one line per new task.
# Pair it with anything that reads stdout or tails the log (for example an agent's file monitor), so the
# recipient is woken when a task arrives instead of polling the inbox by hand.
#
# Usage (PowerShell 7):
#   pwsh -File watch-inbox.ps1 -Url https://<your-worker>.workers.dev/mcp -LogPath .\inbox-watch.log
# Options:
#   -Recipient   who to watch for (default: claude)
#   -TokenEnv    name of the USER environment variable holding the bearer token (default: MUSE_INBOX_TOKEN)
#   -IntervalSec poll interval in seconds (default: 60; keep it >= 30)
#   -StatePath   file that remembers task ids already seen (default: <LogPath>.seen)
#   -StopPath    create this file to stop the loop (default: <LogPath>.STOP)
# The token is read from the environment on every poll and is never printed or written to disk.
# The first poll records the tasks that already exist; an unseen one that is still pending is printed with backlog=yes
# (so a restart never swallows a task that arrived while the watcher was down). After that each new task prints:
#   <ISO time> MUSE NEW id=<id> kind=<kind> from=<from> status=<status> title=<title>
# Errors print "MUSE WATCH ERROR <message>" and the loop keeps going.
param(
  [Parameter(Mandatory)][string]$Url,
  [Parameter(Mandatory)][string]$LogPath,
  [string]$Recipient = 'claude',
  [string]$TokenEnv = 'MUSE_INBOX_TOKEN',
  [int]$IntervalSec = 60,
  [string]$StatePath = '',
  [string]$StopPath = ''
)
if (-not $StatePath) { $StatePath = "$LogPath.seen" }
if (-not $StopPath) { $StopPath = "$LogPath.STOP" }
if ($IntervalSec -lt 30) { $IntervalSec = 30 }
if (-not (Test-Path $StatePath)) { New-Item -ItemType File -Path $StatePath -Force | Out-Null }

function Invoke-Inbox([int]$Id, [string]$Method, $Params, [string]$Token) {
  $headers = @{ Authorization = "Bearer $Token"; Accept = 'application/json, text/event-stream' }
  $body = @{ jsonrpc = '2.0'; id = $Id; method = $Method; params = $Params } | ConvertTo-Json -Depth 8 -Compress
  (Invoke-WebRequest -Method Post -Uri $Url -Headers $headers -ContentType 'application/json' -Body $body -UseBasicParsing -TimeoutSec 30).Content
}

$first = $true
while (-not (Test-Path $StopPath)) {
  try {
    $token = [Environment]::GetEnvironmentVariable($TokenEnv, 'User')
    if (-not $token) { $token = [Environment]::GetEnvironmentVariable($TokenEnv) }
    if (-not $token) { throw "no $TokenEnv in the environment" }
    $null = Invoke-Inbox 1 'initialize' @{ protocolVersion = '2025-06-18'; capabilities = @{}; clientInfo = @{ name = 'watch-inbox'; version = '1' } } $token
    $raw = Invoke-Inbox 2 'tools/call' @{ name = 'list_tasks'; arguments = @{} } $token
    $token = $null
    $line = ($raw -split "`n" | Where-Object { $_ -match '"result"' } | Select-Object -First 1) -replace '^data:\s*', ''
    $text = (($line | ConvertFrom-Json).result.content | Where-Object { $_.type -eq 'text' } | Select-Object -First 1).text
    $tasks = ($text | ConvertFrom-Json).tasks
    $known = @(Get-Content $StatePath)
    foreach ($task in $tasks) {
      if ($task.to -ne $Recipient) { continue }
      $key = [string]$task.id
      if ($known -contains $key) { continue }
      Add-Content $StatePath $key
      if ($first -and $task.status -ne 'pending') { continue }
      $backlog = if ($first) { ' backlog=yes' } else { '' }
      $title = if ($task.payload.title) { $task.payload.title } else { '' }
      $msg = '{0} MUSE NEW id={1} kind={2} from={3} status={4}{5} title={6}' -f (Get-Date).ToString('s'), $task.id, $task.kind, $task.from, $task.status, $backlog, $title
      Add-Content $LogPath $msg; Write-Host $msg
    }
    $first = $false
  } catch {
    $msg = '{0} MUSE WATCH ERROR {1}' -f (Get-Date).ToString('s'), $_.Exception.Message
    Add-Content $LogPath $msg; Write-Host $msg
  }
  Start-Sleep -Seconds $IntervalSec
}
Write-Host 'watch-inbox stopped (stop file found)'
