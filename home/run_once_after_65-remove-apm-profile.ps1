# Windows: run_once_after_65-remove-apm-profile.ps1
# One-time cleanup of the retired APM profile, which was replaced by native plugin
# marketplaces (see run_after_60-sync-agent-plugins and docs/architecture.md).
# Deletes the files recorded in the APM ownership ledger only when their content still
# matches the recorded SHA-256, prunes the folders that become empty, and finally deletes
# the APM state folder. The apm-p-* entries in the Claude Code and GitHub Copilot CLI
# settings are removed by their modify_settings.json templates.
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

# Remove empty folders above a deleted file while they are strictly under one of the
# managed roots. The roots themselves and ~/.agents/skills are always kept.
function Remove-EmptyParentFolder {
  [CmdletBinding(SupportsShouldProcess = $true)]
  param([Parameter(Mandatory = $true)] [string] $Path)
  $current = [System.IO.Path]::GetDirectoryName($Path)
  while ($current) {
    if (@($stops | Where-Object { Test-PathEqual $current $_ }).Count -gt 0) { break }
    if (@($roots | Where-Object { Test-StrictlyUnder $current $_ }).Count -eq 0) { break }
    if (@(Get-ChildItem -LiteralPath $current -Force -ErrorAction SilentlyContinue).Count -gt 0) { break }
    if (-not $PSCmdlet.ShouldProcess($current, 'Remove empty folder')) { break }
    try {
      Remove-Item -LiteralPath $current -Force
    } catch {
      break
    }
    $current = [System.IO.Path]::GetDirectoryName($current)
  }
}

$deleted = 0
$kept = 0
$entries = if ($null -eq $files) { @() } else { @($files.PSObject.Properties) }
foreach ($entry in $entries) {
  $path = [string]$entry.Name
  $recorded = $entry.Value
  $safe = $recorded -is [string] -and [System.IO.Path]::IsPathRooted($path) -and
    -not (@($path -split '[\\/]') -contains '..') -and (Test-StrictlyUnder $path $homeFull)
  if (-not $safe) {
    Write-Warning "Keeping ledger entry outside the home folder: $path"
    $kept++
    continue
  }

  try {
    $item = Get-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
    if ($null -eq $item) {
      continue
    }
    if ($item.PSIsContainer -or ($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint)) {
      $kept++
      continue
    }
    $current = (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash
    if (-not [string]::Equals($current, $recorded, [System.StringComparison]::OrdinalIgnoreCase)) {
      Write-Output "==> Keeping modified file: $path"
      $kept++
      continue
    }
    Remove-Item -LiteralPath $path -Force
    $deleted++
    Remove-EmptyParentFolder -Path $path
  } catch {
    Write-Warning "Cannot remove ${path}: $_"
    $kept++
  }
}

try {
  Remove-Item -LiteralPath $stateDir -Recurse -Force
  Write-Output "==> Removed the APM state folder $stateDir"
} catch {
  Write-Warning "Cannot delete the APM state folder ${stateDir}: $_"
}

Write-Output "==> APM profile cleanup finished: $deleted file(s) deleted, $kept file(s) kept"
exit 0
