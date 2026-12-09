<#
.SYNOPSIS
  Opens the HeyAutomation UI in the browser, but only if the process listening on the port is OUR service.
.DESCRIPTION
  Another local process could grab port 4747 and show a fake login page. Before opening the browser this script
  reads the pid from <DataDir>\service.lock and checks that Get-NetTCPConnection -LocalPort <Port> reports the same
  process (a node.exe) as the owner of the listening socket. If not, it prints why and does not open anything.
  The desktop launcher (if you have one, outside this repo) should call this script.
#>
[CmdletBinding()]
param(
  [string]$DataDir = $(if ($env:HEYAUTO_DATA_DIR) { $env:HEYAUTO_DATA_DIR } else { (Join-Path $(if ($env:HEYAUTO_HOME) { $env:HEYAUTO_HOME } else { Join-Path $env:USERPROFILE 'HeyAutomation' }) 'data') }),
  [int]$Port = $(if ($env:HEYAUTO_PORT) { [int]$env:HEYAUTO_PORT } else { 4747 }),
  [switch]$NoOpen
)
$ErrorActionPreference = 'Stop'

$lockFile = Join-Path $DataDir 'service.lock'
if (-not (Test-Path -LiteralPath $lockFile)) { Write-Error "Service is not running (no $lockFile)."; exit 1 }
$lockPid = [int](Get-Content -LiteralPath $lockFile -Raw | ConvertFrom-Json).pid

$owners = @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique)
if ($owners.Count -eq 0) { Write-Error "Nothing is listening on port $Port."; exit 1 }
if ($owners.Count -ne 1 -or $owners[0] -ne $lockPid) {
  Write-Error "Port $Port is owned by pid $($owners -join ',') but the HeyAutomation service is pid $lockPid. Not opening the browser."
  exit 2
}
$proc = Get-Process -Id $lockPid -ErrorAction SilentlyContinue
if (-not $proc -or $proc.ProcessName -ne 'node') { Write-Error "Pid $lockPid is not a node process. Not opening the browser."; exit 2 }

$url = "http://127.0.0.1:$Port/"
if ($NoOpen) { Write-Output "OK: $url is served by pid $lockPid"; return }
Start-Process $url
