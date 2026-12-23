# Runs the research build of T3 Code at http://127.0.0.1:5733, with data separate from your everyday install.
# -Build: rebuild the app after its code changes. -Dev: run straight from the code.
# -NoBrowser: do not open the web page when the app is ready.
param([switch]$Build, [switch]$Dev, [switch]$NoBrowser)
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$data = Join-Path $root '.t3-dev'
$server = Join-Path $root 't3code\apps\server\dist\bin.mjs'
$env:T3CODE_WORKFLOWS = Join-Path $root 'workflows'
# As in start.mjs: a small window in your own Claude settings makes long studies fail.
if (-not $env:CLAUDE_CODE_AUTO_COMPACT_WINDOW) { $env:CLAUDE_CODE_AUTO_COMPACT_WINDOW = '500000' }
$env:PATH = "$(Join-Path $root 't3code\node_modules\.bin');$env:PATH"
Set-Location (Join-Path $root 't3code')
if ($Dev) {
  node scripts/dev-runner.ts dev --browser --home-dir $data
  exit $LASTEXITCODE
}
if ($Build -or -not (Test-Path $server)) {
  vp run --filter '@t3tools/web' --filter t3 build
  if ($LASTEXITCODE -ne 0) { throw 'The app failed to build.' }
}
if (-not $NoBrowser) {
  $null = Start-Job -ArgumentList (Join-Path $root 'open.ps1') -ScriptBlock {
    param($open)
    foreach ($second in 1..60) {
      try { $null = Invoke-WebRequest 'http://127.0.0.1:5733/' -UseBasicParsing -TimeoutSec 2; break } catch { Start-Sleep 1 }
    }
    & $open
  }
}
# The home folder is the working folder, so that browsing for folders does not start in the app's code.
node $server serve $HOME --host 127.0.0.1 --port 5733 --base-dir $data
