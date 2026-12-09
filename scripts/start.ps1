<#
.SYNOPSIS
  Starts the HeyAutomation service (node dist/index.js) with no window.
.DESCRIPTION
  Runs from the app folder (the parent of this scripts folder). The service writes its own log to
  <DataDir>\logs\service.log; this script also captures anything node prints before the logger is up
  (crashes while loading modules) in service-console.log / service-console.err.log next to it.
  Data dir: env HEYAUTO_DATA_DIR, default <HEYAUTO_HOME or %USERPROFILE%\HeyAutomation>\data. Build first: npm run build.
  -NodeExe must be the ABSOLUTE path of node.exe (the logon task passes it). There is no PATH lookup, so a
  planted node.exe earlier in PATH cannot be picked up. Refuses to start if other principals can write to the
  HeyAutomation folders (see harden-acl.ps1); HEYAUTO_ALLOW_INSECURE_ACL=1 overrides it (tests only).
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$NodeExe
)
$ErrorActionPreference = 'Stop'

if (-not [IO.Path]::IsPathRooted($NodeExe) -or -not (Test-Path -LiteralPath $NodeExe -PathType Leaf) -or ([IO.Path]::GetFileName($NodeExe) -ne 'node.exe')) {
  throw "-NodeExe must be the absolute path of an existing node.exe, got: $NodeExe"
}

$appDir = Split-Path -Parent $PSScriptRoot
$entry = Join-Path $appDir 'dist\index.js'
if (-not (Test-Path -LiteralPath $entry)) { throw "Build missing: $entry (run 'npm run build' in $appDir)" }

$dataDir = if ($env:HEYAUTO_DATA_DIR) { $env:HEYAUTO_DATA_DIR } else { (Join-Path $(if ($env:HEYAUTO_HOME) { $env:HEYAUTO_HOME } else { Join-Path $env:USERPROFILE 'HeyAutomation' }) 'data') }
$autoDir = if ($env:HEYAUTO_AUTOMATIONS_DIR) { $env:HEYAUTO_AUTOMATIONS_DIR } else { (Join-Path $(if ($env:HEYAUTO_HOME) { $env:HEYAUTO_HOME } else { Join-Path $env:USERPROFILE 'HeyAutomation' }) 'automations') }

. (Join-Path $PSScriptRoot 'acl-check.ps1')
Assert-HeyAcl -Paths @($dataDir, $autoDir, $appDir, (Split-Path -Parent $dataDir), (Split-Path -Parent $autoDir))

$logDir = Join-Path $dataDir 'logs'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null

# -PassThru + exit code: the scheduled task only sees a failure (and restarts) if this script ends with node's code
$p = Start-Process -FilePath $NodeExe -ArgumentList @('dist/index.js') -WorkingDirectory $appDir -WindowStyle Hidden -Wait -PassThru `
  -RedirectStandardOutput (Join-Path $logDir 'service-console.log') `
  -RedirectStandardError (Join-Path $logDir 'service-console.err.log')
exit $p.ExitCode
