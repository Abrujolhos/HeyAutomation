<#
.SYNOPSIS
  Prints (and with -Apply runs) the icacls commands that leave only SYSTEM, Administrators and you with control of the HeyAutomation folder.
.DESCRIPTION
  Uses SIDs, so it works on any Windows language: *S-1-5-18 (SYSTEM), *S-1-5-32-544 (Administrators) and your own SID.
  Without -Apply nothing is changed. With -Apply, inheritance from the parent (for example "Authenticated Users: Modify"
  on a drive root) is removed and the grants are replaced. Run it from an elevated prompt.
#>
[CmdletBinding()]
param(
  [string]$Root = $(if ($env:HEYAUTO_HOME) { $env:HEYAUTO_HOME } else { Join-Path $env:USERPROFILE 'HeyAutomation' }),
  [switch]$Apply
)
$ErrorActionPreference = 'Stop'

$me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$grants = @('*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F', "*${me}:(OI)(CI)F")
$icaclsArgs = @($Root, '/inheritance:r', '/grant:r') + $grants

Write-Output 'Commands (same in PowerShell and cmd):'
Write-Output ('  icacls ' + (($icaclsArgs | ForEach-Object { '"' + $_ + '"' }) -join ' '))

if (-not $Apply) {
  Write-Output 'Not applied. Run again with -Apply (elevated) to run them.'
  return
}
if (-not (Test-Path -LiteralPath $Root)) { throw "Folder not found: $Root" }
& icacls.exe @icaclsArgs
if ($LASTEXITCODE -ne 0) { throw "icacls failed with exit code $LASTEXITCODE" }
Write-Output "Applied to $Root."
