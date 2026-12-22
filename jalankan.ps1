# Menjalankan T3 Code versi riset di http://127.0.0.1:5733 dengan data terpisah dari instalasi harian.
# -Bangun: susun ulang aplikasi setelah kodenya berubah. -Pengembangan: jalankan langsung dari kode.
# -TanpaPeramban: jangan membuka web setelah aplikasi siap.
param([switch]$Bangun, [switch]$Pengembangan, [switch]$TanpaPeramban)
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$data = Join-Path $root '.t3-dev'
$server = Join-Path $root 't3code\apps\server\dist\bin.mjs'
$env:T3CODE_WORKFLOWS = Join-Path $root 'workflows'
$env:PATH = "$(Join-Path $root 't3code\node_modules\.bin');$env:PATH"
Set-Location (Join-Path $root 't3code')
if ($Pengembangan) {
  node scripts/dev-runner.ts dev --browser --home-dir $data
  exit $LASTEXITCODE
}
if ($Bangun -or -not (Test-Path $server)) {
  vp run --filter '@t3tools/web' --filter t3 build
  if ($LASTEXITCODE -ne 0) { throw 'Aplikasi gagal disusun.' }
}
if (-not $TanpaPeramban) {
  $null = Start-Job -ArgumentList (Join-Path $root 'buka.ps1') -ScriptBlock {
    param($buka)
    foreach ($detik in 1..60) {
      try { $null = Invoke-WebRequest 'http://127.0.0.1:5733/' -UseBasicParsing -TimeoutSec 2; break } catch { Start-Sleep 1 }
    }
    & $buka
  }
}
# Folder pribadi sebagai folder kerja, supaya penelusuran folder tidak dimulai dari kode aplikasi.
node $server serve $HOME --host 127.0.0.1 --port 5733 --base-dir $data
