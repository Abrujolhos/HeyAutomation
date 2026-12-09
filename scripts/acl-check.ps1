<#
.SYNOPSIS
  Shared ACL check (dot-source it). Mirrors src/security/acl.ts: keep both in step.
.DESCRIPTION
  Get-HeyAclOffenders lists Allow entries that give Write/Modify/FullControl on the given folders to anyone
  other than the current user, SYSTEM (S-1-5-18) or Administrators (S-1-5-32-544). Folders that do not exist
  yet are checked through their nearest existing parent. Assert-HeyAcl throws when there are offenders, unless
  the environment variable HEYAUTO_ALLOW_INSECURE_ACL=1 is set (then it only prints a loud warning).
#>
function Get-HeyAclOffenders {
  param([Parameter(Mandatory)][string[]]$Paths)
  $me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  $ok = @('S-1-5-18', 'S-1-5-32-544', 'S-1-3-0', $me)
  # WriteData, AppendData, WriteExtendedAttributes, DeleteSubdirectoriesAndFiles, WriteAttributes, Delete,
  # ChangePermissions, TakeOwnership, GenericAll, GenericWrite
  $mask = 0x2 -bor 0x4 -bor 0x10 -bor 0x40 -bor 0x100 -bor 0x10000 -bor 0x40000 -bor 0x80000 -bor 0x10000000 -bor 0x40000000
  $seen = @{}
  foreach ($p in $Paths) {
    $t = [IO.Path]::GetFullPath($p)
    while ($t -and -not (Test-Path -LiteralPath $t)) { $t = Split-Path -Parent $t }
    if (-not $t -or $seen.ContainsKey($t)) { continue }
    $seen[$t] = $true
    foreach ($r in (Get-Acl -LiteralPath $t).Access) {
      if ($r.AccessControlType -ne 'Allow') { continue }
      try { $sid = $r.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value } catch { $sid = [string]$r.IdentityReference }
      if ($ok -contains $sid -or $sid.StartsWith('S-1-5-80-')) { continue }
      if (([int]$r.FileSystemRights -band $mask) -ne 0) {
        [pscustomobject]@{ Path = $t; Identity = [string]$r.IdentityReference; Sid = $sid; Rights = [string]$r.FileSystemRights }
      }
    }
  }
}

function Assert-HeyAcl {
  param([Parameter(Mandatory)][string[]]$Paths)
  $bad = @(Get-HeyAclOffenders -Paths $Paths)
  if ($bad.Count -eq 0) { return }
  $lines = @($bad | ForEach-Object { "  $($_.Path): $($_.Identity) ($($_.Sid)) can write [$($_.Rights)]" })
  if ($env:HEYAUTO_ALLOW_INSECURE_ACL -eq '1') {
    Write-Warning '*** INSECURE ACL ALLOWED BY HEYAUTO_ALLOW_INSECURE_ACL=1: other principals can modify the service folders (they could run code as you). ***'
    $lines | ForEach-Object { Write-Warning $_ }
    return
  }
  $nl = [Environment]::NewLine
  throw ('Refused: other principals can write to the HeyAutomation folders (they could change automations and run code as you):' + $nl +
    ($lines -join $nl) + $nl + 'Fix: run scripts\harden-acl.ps1 (prints the icacls commands; -Apply runs them). Override only for tests: HEYAUTO_ALLOW_INSECURE_ACL=1.')
}
