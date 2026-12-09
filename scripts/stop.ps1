<#
.SYNOPSIS
  Stops the HeyAutomation service (the node process recorded in <DataDir>\service.lock).
.DESCRIPTION
  Windows has no graceful stop for a hidden console process, so this ends the process; the single-instance mutex is
  an OS object that disappears with the process, and running automations are marked 'lost' on the next start.
  service.lock is informational only: before stopping, the pid must (1) be a node.exe whose command line runs
  dist\index.js, (2) have a creation time that matches `startedAt` recorded in the lock by the service (a recycled pid
  fails this), and (3) own the listening port (-Port, else env HEYAUTO_PORT, else 4747). Anything else is refused.
  Data dir: -DataDir, else env HEYAUTO_DATA_DIR, else <HEYAUTO_HOME or %USERPROFILE%\HeyAutomation>\data.
#>
[CmdletBinding()]
param(
  [string]$DataDir = $(if ($env:HEYAUTO_DATA_DIR) { $env:HEYAUTO_DATA_DIR } else { (Join-Path $(if ($env:HEYAUTO_HOME) { $env:HEYAUTO_HOME } else { Join-Path $env:USERPROFILE 'HeyAutomation' }) 'data') }),
  [int]$Port = $(if ($env:HEYAUTO_PORT) { [int]$env:HEYAUTO_PORT } else { 4747 })
)
$ErrorActionPreference = 'Stop'
# Write-Error with $ErrorActionPreference='Stop' ends the script before `exit N` (exit code 1): write to stderr by hand.
function Fail([string]$Message, [int]$Code) { [Console]::Error.WriteLine($Message); exit $Code }

$lockFile = Join-Path $DataDir 'service.lock'
if (-not (Test-Path -LiteralPath $lockFile)) { Write-Output "Not running (no $lockFile)."; exit 0 }
$lock = Get-Content -LiteralPath $lockFile -Raw | ConvertFrom-Json
$lockPid = [int]$lock.pid

$proc = Get-CimInstance Win32_Process -Filter "ProcessId = $lockPid" -ErrorAction SilentlyContinue
if (-not $proc) { Write-Output "Pid $lockPid is gone; nothing to stop (stale pid file)."; exit 0 }
if ($proc.Name -ne 'node.exe' -or $proc.CommandLine -notmatch 'dist[/\\]index\.js') {
  Fail "Pid $lockPid is not the HeyAutomation node process ($($proc.Name)). Not stopping it." 2
}
if (-not $lock.startedAt) { Fail "service.lock has no startedAt (written by an older version). Not stopping pid $lockPid; stop it by hand." 2 }
# PowerShell 7 turns ISO strings into [datetime] by itself; 5.1 leaves a string
$expected = if ($lock.startedAt -is [datetime]) { $lock.startedAt.ToUniversalTime() } else { ([datetime]::Parse([string]$lock.startedAt, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind)).ToUniversalTime() }
$actual = $proc.CreationDate.ToUniversalTime()
if ([math]::Abs(($actual - $expected).TotalSeconds) -gt 5) {
  Fail "Pid $lockPid was created at $($actual.ToString('o')) but the service started at $($expected.ToString('o')): the pid was recycled. Not stopping it." 2
}
$owners = @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique)
if ($owners -notcontains $lockPid) {
  Fail "Pid $lockPid does not own port $Port (owners: $($owners -join ',')). Not stopping it." 2
}
Stop-Process -Id $lockPid -Force
$deadline = (Get-Date).AddSeconds(10)
while ((Get-Date) -lt $deadline -and (Get-Process -Id $lockPid -ErrorAction SilentlyContinue)) { Start-Sleep -Milliseconds 200 }
if (Get-Process -Id $lockPid -ErrorAction SilentlyContinue) { Fail "Pid $lockPid did not exit." 1 }
Write-Output "Stopped HeyAutomation (pid $lockPid)."
