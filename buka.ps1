# Membuka T3 Code versi riset yang sedang berjalan di browser, dengan tautan masuk sekali pakai.
$cli = Join-Path $PSScriptRoot 't3code\apps\server\src\bin.ts'
$output = node $cli auth pairing create --base-dir (Join-Path $PSScriptRoot '.t3-dev') --base-url 'http://127.0.0.1:5733' --ttl 15m 2>&1 | Out-String
if ($output -notmatch 'http://127\.0\.0\.1:5733/pair\S*') { throw "Tautan gagal dibuat. Jalankan .\jalankan.ps1 lebih dahulu.`n$output" }
if ($args -contains '-Uji') { 'Tautan berhasil dibuat.' } else { Start-Process $Matches[0] }
