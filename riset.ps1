# Memulai atau melanjutkan riset: .\riset.ps1 'D:\folder-riset' [-TanpaPersetujuan] [-Compute '<json>'] [-Bahasa Indonesian]
param(
  [Parameter(Mandatory)][string]$Folder,
  [switch]$TanpaPersetujuan,
  [string]$Compute = '{"kind":"local"}',
  [int]$MaksPutaran = 3,
  [string]$Bahasa = 'English',
  [string]$Kunci
)
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$data = Join-Path $root '.t3-dev'
$cli = Join-Path $root 't3code\apps\server\src\bin.ts'
$path = (Resolve-Path -LiteralPath $Folder).ProviderPath.TrimEnd('\')
if (-not $Kunci) { $Kunci = $path.ToLowerInvariant() }

# Windows PowerShell menganggap keluaran stderr sebuah program sebagai galat.
$ErrorActionPreference = 'Continue'
# Proyek yang sudah terdaftar ditolak oleh perintah ini; hal itu tidak menghalangi riset.
$added = node $cli project add $path --base-dir $data 2>&1 | Out-String
if ($LASTEXITCODE -ne 0 -and $added -notmatch 'already|exists') { throw $added }

$payload = @{
  project     = $path
  checkpoints = -not $TanpaPersetujuan
  maxRounds   = $MaksPutaran
  language    = $Bahasa
  compute     = $Compute | ConvertFrom-Json
} | ConvertTo-Json -Compress -Depth 5
# Sebelum PowerShell 7.3, tanda kutip dan spasi di dalam argumen program tidak diteruskan utuh.
if ($PSVersionTable.PSVersion -lt [version]'7.3') { $payload = $payload -replace '(\\*)"', '$1$1\"' -replace ' ', '\u0020' }
# Kunci menjaga satu folder hanya diteliti satu kali pada satu waktu. Riset yang sudah berakhir
# memberi kunci bagi riset berikutnya.
while ($true) {
  $run = node $cli workflow start research --key $Kunci --input $payload --base-dir $data --json 2>$null | Out-String | ConvertFrom-Json
  if (-not $run) { throw 'Riset gagal dimulai. Pastikan .\jalankan.ps1 sedang berjalan.' }
  if ($run.run) { $run = $run.run }
  if (-not $run.endedAt) { break }
  $Kunci = "$($path.ToLowerInvariant())#$($run.runId)"
}
"http://127.0.0.1:5733/research?run=$($run.runId)"
