# Verify the lock classification used by Codex marketplace retries and fallback.
[Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSReviewUnusedParameter', '', Scope = 'Function', Target = '*', Justification = 'Test doubles accept production signatures while observing selected arguments.')]
[Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSUseShouldProcessForStateChangingFunctions', '', Scope = 'Function', Target = '*', Justification = 'Test doubles do not change system state.')]
[Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSUseSingularNouns', '', Scope = 'Function', Target = '*', Justification = 'Test doubles retain the production names they replace.')]
[Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSAvoidOverwritingBuiltInCmdlets', '', Scope = 'Function', Target = 'Start-Sleep', Justification = 'The test replaces the delay with a no-op.')]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$scriptPath = Join-Path $PSScriptRoot '../../home/run_after_60-sync-agent-plugins.ps1.tmpl'
$source = Get-Content -LiteralPath $scriptPath -Raw
$functionMatch = [regex]::Match(
  $source,
  '(?ms)^function Test-CodexMarketplaceActivationLock \{.*?^\}'
)
if (-not $functionMatch.Success) {
  throw 'The Codex marketplace activation lock classifier was not found.'
}

$classifierScript = [scriptblock]::Create($functionMatch.Value)
. $classifierScript

$cases = @(
  @{
    Name = 'existing move failure with Windows sharing violation'
    Output = 'failed to move previous marketplace root out of the way: os error 32'
    Expected = $true
  },
  @{
    Name = 'activation failure with Japanese access denied and os error 5'
    Output = 'Failed to upgrade marketplace `tfsugjp-agent-skills`: failed to activate upgraded marketplace at C:\Users\user\.codex\.tmp/marketplaces\tfsugjp-agent-skills: アクセスが拒否されました。 (os error 5)'
    Expected = $true
  },
  @{
    Name = 'activation failure with English access denied'
    Output = 'failed to activate upgraded marketplace at C:\temp\marketplaces\sample: Access is denied (os error 5)'
    Expected = $true
  },
  @{
    Name = 'activation failure with unrelated I/O error'
    Output = 'failed to activate upgraded marketplace at C:\temp\marketplaces\sample: os error 3'
    Expected = $false
  },
  @{
    Name = 'activation failure with a different numeric I/O error'
    Output = 'failed to activate upgraded marketplace at C:\temp\marketplaces\sample: os error 53'
    Expected = $false
  },
  @{
    Name = 'unrelated marketplace error with access denied'
    Output = 'failed to fetch marketplace metadata: access is denied (os error 5)'
    Expected = $false
  }
)

foreach ($case in $cases) {
  $actual = Test-CodexMarketplaceActivationLock -Output $case.Output
  if ($actual -ne $case.Expected) {
    throw "Unexpected lock classification for '$($case.Name)'. Expected $($case.Expected), got $actual."
  }
}

$callCount = [regex]::Matches($source, 'Test-CodexMarketplaceActivationLock -Output').Count
if ($callCount -ne 1) {
  throw "Expected the retry loop to classify each failure once and reuse that result for fallback, found $callCount call(s)."
}

# Load the real sync function from the template and stub its external dependencies.
$syncStart = $source.IndexOf('function Sync-CodexPlugin {', [StringComparison]::Ordinal)
$syncEnd = $source.IndexOf("`nforeach (`$step", $syncStart, [StringComparison]::Ordinal)
if ($syncStart -lt 0 -or $syncEnd -lt 0) {
  throw 'The Codex marketplace sync function could not be extracted from the template.'
}
$syncScript = [scriptblock]::Create($source.Substring($syncStart, $syncEnd - $syncStart))
. $syncScript

$script:SyncScenario = $null
$script:SyncCalls = [System.Collections.Generic.List[object]]::new()
$script:TestEntry = @{ source_type = 'git'; source = 'https://example.invalid/marketplace.git' }
$script:Failures = 0
$script:marketplaces = @(@{ Name = 'sample'; Repo = 'owner/repo'; Plugins = @('sample-plugin'); Sparse = @(); Tools = @('codex') })
$env:CODEX_HOME = 'C:\test\codexhome'

function Resolve-CodexCli { 'codex' }
function Resolve-AgentCli { param([string]$Name) 'git' }
function Get-CodexSnapshotRoot { param($CodexHome, $LocalAppData) 'C:\test\snapshots' }
function Start-CodexAppServer {
  param([string]$Command)
  $inputStream = [pscustomobject]@{}
  $inputStream | Add-Member ScriptMethod Flush {} -Force
  $inputStream | Add-Member ScriptMethod Dispose {} -Force
  $script:CodexAppServerInput = $inputStream
  $standardInput = [pscustomobject]@{}
  $standardInput | Add-Member ScriptMethod Close {} -Force
  $server = [pscustomobject]@{ Id = 1; StandardInput = $standardInput }
  $server | Add-Member ScriptMethod WaitForExit { param($Timeout) return $true } -Force
  $server | Add-Member ScriptMethod Dispose {} -Force
  return $server
}
function Test-TargetsTool { param($Marketplace, $Tool) $true }
function Get-CodexConfig { param($Process) @{} }
function Get-CodexMarketplaceEntry { param($Config, $Name) $script:TestEntry }
function Get-CodexUserMarketplaceEntry { param($Config, $Name) @{ Entry = $script:TestEntry; Version = '42' } }
function Test-CodexBaseUserIsEffective { param($Config, $Name, $UserEntry) $true }
function Test-GitSourceMatchesRepository { param($Git, $Source, $Repository) $true }
function Test-CodexMarketplacePinned { param($EffectiveEntry, $BaseEntry) $false }
function Get-CodexMarketplaceSnapshot {
  param($Git, $Repository, $Name, $SparsePaths, $SnapshotRoot, $MarketplacePlugins)
  $script:SyncCalls.Add('snapshot')
  @{ Path = 'C:\test\snapshots\sample\rev1'; Revision = 'rev1' }
}
function Set-CodexMarketplaceSource { param($Process, $Name, $SourcePath, $ExpectedVersion, $CurrentEntry, $LatestConfig) $script:SyncCalls.Add('set-source') }
function Remove-SupersededCodexSnapshots { param($SnapshotRoot, $Name, $AppServerId, $CodexCommand, $ActivePath) }
function Update-CodexPlugins { param($Codex, $Config, $Marketplace, $Name, $Revision, $CacheRoot, $ReceiptRoot) $script:SyncCalls.Add('update-plugins') }
function Add-SyncFailure { param([string]$Message) $script:Failures++; $script:SyncCalls.Add("failure:$Message") }
function Invoke-AgentCli {
  param([string]$Command, [string[]]$Arguments, [switch]$Capture)
  if ($Arguments[0] -eq 'plugin' -and $Arguments[1] -eq 'marketplace' -and $Arguments[2] -eq 'upgrade') {
    $script:SyncScenario.UpgradeCount++
    return @{ ExitCode = 1; Output = @($script:SyncScenario.Error) }
  }
  throw "Unexpected native command in sync test: $($Arguments -join ' ')"
}
function Start-Sleep { param([int]$Seconds) }

$script:SyncScenario = @{
  Error = 'failed to activate upgraded marketplace at C:\temp\marketplaces\sample: アクセスが拒否されました。 (os error 5)'
  UpgradeCount = 0
}
$script:SyncCalls.Clear()
$script:Failures = 0
Sync-CodexPlugin | Out-Null
if ($script:SyncScenario.UpgradeCount -ne 3) {
  throw "Expected the real upgrade loop to retry three times, got $($script:SyncScenario.UpgradeCount)."
}
if (@($script:SyncCalls | Where-Object { $_ -eq 'snapshot' }).Count -ne 1 -or
    @($script:SyncCalls | Where-Object { $_ -eq 'set-source' }).Count -ne 1 -or
    @($script:SyncCalls | Where-Object { $_ -eq 'update-plugins' }).Count -ne 1 -or
    $script:Failures -ne 0) {
  throw 'The Japanese activation error did not complete the snapshot fallback path.'
}

$script:SyncScenario = @{
  Error = 'failed to activate upgraded marketplace at C:\temp\marketplaces\sample: os error 3'
  UpgradeCount = 0
}
$script:SyncCalls.Clear()
$script:Failures = 0
Sync-CodexPlugin | Out-Null
if ($script:SyncScenario.UpgradeCount -ne 1) {
  throw "Expected an unrelated activation error to stop after one attempt, got $($script:SyncScenario.UpgradeCount)."
}
if (@($script:SyncCalls | Where-Object { $_ -eq 'snapshot' -or $_ -eq 'set-source' -or $_ -eq 'update-plugins' }).Count -ne 0 -or
    $script:Failures -ne 1) {
  throw 'An unrelated activation error incorrectly entered the snapshot fallback path.'
}

Write-Output "Codex marketplace activation lock tests passed ($($cases.Count) classifier cases and 2 sync scenarios)."
