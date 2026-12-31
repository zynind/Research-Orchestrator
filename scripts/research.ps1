# Starts or continues a research from the terminal: .\scripts\research.ps1 'D:\my-study' [-NoApprovals] [-Compute '<json>'] [-Language Indonesian]
param(
  [Parameter(Mandatory)][string]$Folder,
  [switch]$NoApprovals,
  [string]$Compute = '{"kind":"local"}',
  [int]$MaxRounds = 3,
  [string]$Language = 'English',
  [string]$Key
)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot
$data = Join-Path $root '.t3-dev'
$cli = Join-Path $root 't3code\apps\server\src\bin.ts'
$path = (Resolve-Path -LiteralPath $Folder).ProviderPath.TrimEnd('\')
if (-not $Key) { $Key = $path.ToLowerInvariant() }

# Windows PowerShell treats a program's stderr output as an error.
$ErrorActionPreference = 'Continue'
# This command refuses a project that is already registered; that does not block the research.
$added = node $cli project add $path --base-dir $data 2>&1 | Out-String
if ($LASTEXITCODE -ne 0 -and $added -notmatch 'already|exists') { throw $added }

$payload = @{
  project     = $path
  checkpoints = -not $NoApprovals
  maxRounds   = $MaxRounds
  language    = $Language
  compute     = $Compute | ConvertFrom-Json
} | ConvertTo-Json -Compress -Depth 5
# Before PowerShell 7.3, quotes and spaces inside program arguments are not passed on intact.
if ($PSVersionTable.PSVersion -lt [version]'7.3') { $payload = $payload -replace '(\\*)"', '$1$1\"' -replace ' ', '\u0020' }
# The key keeps one folder to one research at a time. A research that has ended gives the next
# one its key.
while ($true) {
  $run = node $cli workflow start research --key $Key --input $payload --base-dir $data --json 2>$null | Out-String | ConvertFrom-Json
  if (-not $run) { throw 'Could not start the research. Open the app first with Open-Windows.bat.' }
  if ($run.run) { $run = $run.run }
  if (-not $run.endedAt) { break }
  $Key = "$($path.ToLowerInvariant())#$($run.runId)"
}
"http://127.0.0.1:5733/research?run=$($run.runId)"
