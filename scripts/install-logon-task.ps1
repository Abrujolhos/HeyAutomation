<#
.SYNOPSIS
  Registers the "HeyAutomation" scheduled task: at user logon, hidden, runs scripts\start.ps1 with an absolute node.exe.
.DESCRIPTION
  Only touches the Windows Task Scheduler when run WITHOUT -PrintOnly. Review it with -PrintOnly first.
  After registering, exports the task XML to <root>\cronjobs\HeyAutomation.xml (root = HEYAUTO_HOME or %USERPROFILE%\HeyAutomation).
  -PrintOnly prints what would be registered and changes nothing (no task, no file).
  Node: resolved ONCE here to an absolute path and passed to start.ps1 as -NodeExe. Without -NodePath the node found
  by Get-Command must live under Program Files\nodejs, otherwise pass -NodePath explicitly.
  Refuses to install if other principals can write to the HeyAutomation folders (see harden-acl.ps1);
  HEYAUTO_ALLOW_INSECURE_ACL=1 overrides it (tests only).
#>
[CmdletBinding()]
param(
  [switch]$PrintOnly,
  [string]$TaskName = 'HeyAutomation',
  [string]$XmlPath = (Join-Path $(if ($env:HEYAUTO_HOME) { $env:HEYAUTO_HOME } else { Join-Path $env:USERPROFILE 'HeyAutomation' }) 'cronjobs\HeyAutomation.xml'),
  [string]$NodePath,
  [string]$Root = $(if ($env:HEYAUTO_HOME) { $env:HEYAUTO_HOME } else { Join-Path $env:USERPROFILE 'HeyAutomation' })
)
$ErrorActionPreference = 'Stop'

function Resolve-HeyNode {
  param([string]$Given)
  if ($Given) {
    $p = $Given
  } else {
    $cmd = Get-Command node -CommandType Application -ErrorAction Stop | Select-Object -First 1
    $p = $cmd.Source
    $trusted = @($env:ProgramFiles, ${env:ProgramFiles(x86)}) | Where-Object { $_ } | ForEach-Object { Join-Path $_ 'nodejs' }
    $dir = Split-Path -Parent $p
    if (-not ($trusted | Where-Object { [string]::Equals($_.TrimEnd('\'), $dir.TrimEnd('\'), 'OrdinalIgnoreCase') })) {
      throw "node found at $p is not under Program Files\nodejs; pass -NodePath with the node.exe you trust."
    }
  }
  if (-not [IO.Path]::IsPathRooted($p) -or -not (Test-Path -LiteralPath $p -PathType Leaf) -or ([IO.Path]::GetFileName($p) -ne 'node.exe')) {
    throw "node must be the absolute path of an existing node.exe, got: $p"
  }
  return (Resolve-Path -LiteralPath $p).ProviderPath
}

$appDir = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot 'acl-check.ps1')
Assert-HeyAcl -Paths @($Root, (Join-Path $Root 'data'), (Join-Path $Root 'automations'), $appDir)

$node = Resolve-HeyNode -Given $NodePath
$start = Join-Path $PSScriptRoot 'start.ps1'
$user = "$env:USERDOMAIN\$env:USERNAME"
$arg = "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$start`" -NodeExe `"$node`""

if ($PrintOnly) {
  Write-Output "Task:     $TaskName"
  Write-Output "Trigger:  at logon of $user"
  Write-Output "Node:     $node"
  Write-Output "Action:   powershell.exe $arg"
  Write-Output "Settings: no time limit, ignore new instance while running, runs on battery"
  Write-Output "XML copy: $XmlPath (written only on a real install)"
  return
}

$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $arg
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal `
  -Description 'HeyAutomation service (local automations). Starts hidden at logon.' -Force | Out-Null

New-Item -ItemType Directory -Force -Path (Split-Path -Parent $XmlPath) | Out-Null
Export-ScheduledTask -TaskName $TaskName | Set-Content -LiteralPath $XmlPath -Encoding Unicode
Write-Output "Registered '$TaskName'. XML exported to $XmlPath"
