# Opens the running research build of T3 Code in the browser, with a one-time sign-in link.
$cli = Join-Path $PSScriptRoot 't3code\apps\server\src\bin.ts'
$output = node $cli auth pairing create --base-dir (Join-Path $PSScriptRoot '.t3-dev') --base-url 'http://127.0.0.1:5733' --ttl 15m 2>&1 | Out-String
if ($output -notmatch 'http://127\.0\.0\.1:5733/pair\S*') { throw "Could not create the link. Run .\start.ps1 first.`n$output" }
if ($args -contains '-Test') { 'The link was created.' } else { Start-Process $Matches[0] }
