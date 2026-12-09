<#
.SYNOPSIS
  Removes the "HeyAutomation" scheduled task (the exported XML in cronjobs\ is kept).
  Does not stop a running service: stop it separately (close the node process or sign out).
#>
[CmdletBinding()]
param([string]$TaskName = 'HeyAutomation')
$ErrorActionPreference = 'Stop'

if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
  Write-Output "Removed task '$TaskName'."
} else {
  Write-Output "Task '$TaskName' is not registered."
}
