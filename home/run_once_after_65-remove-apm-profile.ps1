# Windows: run_once_after_65-remove-apm-profile.ps1
# One-time cleanup of the retired APM profile, which was replaced by native plugin
# marketplaces (see run_after_60-sync-agent-plugins and docs/architecture.md).
# Deletes the files recorded in the APM ownership ledger only when their content still
# matches the recorded SHA-256, prunes the folders that become empty, and finally deletes
# the APM state folder. The apm-p-* entries in the Claude Code and GitHub Copilot CLI
# settings are removed by their modify_settings.json templates.
# Entries outside the home folder, modified files, and files reached through a symlink,
# junction or other reparse point (on the file or any folder between the home folder and
# the file) are preserved. Read, hash and delete errors are failures: when any occur the
# state folder and its ledger are kept so the cleanup can be retried manually.
# Fail-soft: problems are reported as warnings and the script always exits 0.
# Works on PowerShell 7 and Windows PowerShell 5.1.

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$configHome = if ($env:XDG_CONFIG_HOME) { $env:XDG_CONFIG_HOME } else { Join-Path $HOME '.config' }
$stateDir = Join-Path $configHome 'apm-profile'
$ledgerPath = Join-Path $stateDir 'ownership.json'

if (-not (Test-Path -LiteralPath $ledgerPath -PathType Leaf)) {
  exit 0
}

Write-Output "==> Removing the retired APM profile recorded in $ledgerPath"

try {
  $ledger = Get-Content -LiteralPath $ledgerPath -Raw -Encoding UTF8 | ConvertFrom-Json
  if ($null -eq $ledger -or -not ($ledger.PSObject.Properties.Name -contains 'files')) {
    throw 'the ledger has no files object'
  }
  $files = $ledger.files
  if ($null -ne $files -and $files -isnot [System.Management.Automation.PSCustomObject]) {
    throw 'files is not an object'
  }
} catch {
  Write-Warning "Cannot read the APM ownership ledger: $_"
  Write-Warning "APM profile cleanup did not finish; the state folder $stateDir was kept."
  exit 0
}

$pathComparison = if ([System.IO.Path]::DirectorySeparatorChar -eq '\') {
  [System.StringComparison]::OrdinalIgnoreCase
} else {
  [System.StringComparison]::Ordinal
}
$separator = [string][System.IO.Path]::DirectorySeparatorChar
$homeFull = [System.IO.Path]::GetFullPath($HOME).TrimEnd('\', '/')
$roots = @('.agents', '.copilot', '.claude', '.github') | ForEach-Object { Join-Path $homeFull $_ }
$stops = @($roots) + @(Join-Path (Join-Path $homeFull '.agents') 'skills')

function Test-PathEqual {
  param([string] $Left, [string] $Right)
  return [string]::Equals($Left, $Right, $pathComparison)
}

function Test-StrictlyUnder {
  param([string] $Path, [string] $Root)
  return $Path.StartsWith($Root + $separator, $pathComparison)
}

# Succeeds when the existing item at Path is a symlink, junction or other reparse point.
# A missing item is not a link. Errors other than "missing" propagate to the caller.
function Test-ReparsePoint {
  param([Parameter(Mandatory = $true)] [string] $Path)
  if (-not (Test-Path -LiteralPath $Path)) {
    return $false
  }
  $item = Get-Item -LiteralPath $Path -Force
  return [bool]($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint)
}

# Return the first folder strictly between the home folder and Path that is a link, or
# $null when there is none. Following such a folder could delete files outside the profile.
function Get-LinkedAncestor {
  param([Parameter(Mandatory = $true)] [string] $Path)
  $current = [System.IO.Path]::GetDirectoryName($Path)
  while ($current -and (Test-StrictlyUnder $current $homeFull)) {
    if (Test-ReparsePoint -Path $current) {
      return $current
    }
    $current = [System.IO.Path]::GetDirectoryName($current)
  }
  return $null
}

# Remove empty folders above a deleted file while they are strictly under one of the
# managed roots. The roots themselves and ~/.agents/skills are always kept, and a linked
# folder is never removed or entered.
function Remove-EmptyParentFolder {
  [CmdletBinding(SupportsShouldProcess = $true)]
  param([Parameter(Mandatory = $true)] [string] $Path)
  $current = [System.IO.Path]::GetDirectoryName($Path)
  while ($current) {
    if (@($stops | Where-Object { Test-PathEqual $current $_ }).Count -gt 0) { break }
    if (@($roots | Where-Object { Test-StrictlyUnder $current $_ }).Count -eq 0) { break }
    try {
      if (Test-ReparsePoint -Path $current) { break }
      if (@(Get-ChildItem -LiteralPath $current -Force -ErrorAction SilentlyContinue).Count -gt 0) { break }
      if (-not $PSCmdlet.ShouldProcess($current, 'Remove empty folder')) { break }
      Remove-Item -LiteralPath $current -Force
    } catch {
      break
    }
    $current = [System.IO.Path]::GetDirectoryName($current)
  }
}

$deleted = 0
$preserved = 0
$missing = 0
$failed = 0
$entries = if ($null -eq $files) { @() } else { @($files.PSObject.Properties) }
foreach ($entry in $entries) {
  $path = [string]$entry.Name
  $recorded = $entry.Value
  $safe = $recorded -is [string] -and [System.IO.Path]::IsPathRooted($path) -and
    -not (@($path -split '[\\/]') -contains '..') -and (Test-StrictlyUnder $path $homeFull)
  if (-not $safe) {
    Write-Warning "Keeping ledger entry outside the home folder: $path"
    $preserved++
    continue
  }

  try {
    $linkedAncestor = Get-LinkedAncestor -Path $path
    if ($linkedAncestor) {
      Write-Warning "Keeping $path because $linkedAncestor is a symlink, junction or reparse point."
      $preserved++
      continue
    }
    if (-not (Test-Path -LiteralPath $path)) {
      $missing++
      continue
    }
    $item = Get-Item -LiteralPath $path -Force
    if ($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) {
      Write-Warning "Keeping $path because it is a symlink, junction or reparse point."
      $preserved++
      continue
    }
    if ($item.PSIsContainer) {
      Write-Warning "Keeping $path because it is a folder, not a file."
      $preserved++
      continue
    }
    $current = (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash
    if (-not [string]::Equals($current, $recorded, [System.StringComparison]::OrdinalIgnoreCase)) {
      Write-Output "==> Keeping modified file: $path"
      $preserved++
      continue
    }
    Remove-Item -LiteralPath $path -Force
  } catch {
    Write-Warning "Cannot remove ${path}: $_"
    $failed++
    continue
  }
  $deleted++
  Remove-EmptyParentFolder -Path $path
}

$summary = "$deleted file(s) deleted, $preserved preserved, $missing already missing, $failed failed"
if ($failed -gt 0) {
  Write-Warning "APM profile cleanup finished with failures: $summary."
  Write-Warning "The state folder $stateDir and its ledger were kept. Fix the problems above and rerun this script manually to retry the cleanup."
  exit 0
}

try {
  Remove-Item -LiteralPath $stateDir -Recurse -Force
  Write-Output "==> Removed the APM state folder $stateDir"
} catch {
  Write-Warning "Cannot delete the APM state folder ${stateDir}: $_"
}

Write-Output "==> APM profile cleanup finished: $summary"
exit 0
