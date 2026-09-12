<#
  Turn on one council seat with one command. (a.114)

      .\scripts\add-seat-key.ps1 -Seat groq
      .\scripts\add-seat-key.ps1 -Seat gemini -Key AIza... -VercelToken <token>

  What it does, in order:
    1. Looks up which environment variable the seat reads its key from - by
       reading src/lib/seats.ts, so this script cannot drift from the app.
    2. Asks for the key if you did not pass -Key (input is hidden, never echoed).
    3. Writes it into .env.local (local dev).
    4. With a Vercel token (-VercelToken, or $env:VERCEL_TOKEN): sets it on the
       live project too and redeploys, so the seat is answering in about a minute.
       Without one: tells you exactly where to paste it in the Vercel dashboard.

  Keys never appear in the output. Safe to re-run; it replaces the value.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$Seat,
  [string]$Key,
  [string]$VercelToken = $env:VERCEL_TOKEN,
  [switch]$NoDeploy
)
$ErrorActionPreference = 'Stop'
$repo = Split-Path $PSScriptRoot -Parent
Set-Location $repo

# 1. Which variable? The roster in seats.ts is the source of truth.
$src = Get-Content (Join-Path $repo "src\lib\seats.ts") -Raw -Encoding UTF8
$seats = @{}
$re = [regex]'id:\s*"([a-z0-9]+)"[\s\S]*?keyEnv:\s*"([A-Z0-9_]+)"'
foreach ($m in $re.Matches($src)) { $seats[$m.Groups[1].Value] = $m.Groups[2].Value }
$seat = $Seat.Trim().ToLower()
if (-not $seats.ContainsKey($seat)) {
  Write-Host "Unknown seat '$Seat'. Known seats: $(($seats.Keys | Sort-Object) -join ', ')" -ForegroundColor Red
  exit 1
}
$var = $seats[$seat]

# 2. The key.
if (-not $Key) {
  $secure = Read-Host "Paste the $var value (typing is hidden)" -AsSecureString
  $Key = [System.Net.NetworkCredential]::new("", $secure).Password
}
$Key = $Key.Trim()
if (-not $Key) { Write-Host "No key given - nothing changed." -ForegroundColor Yellow; exit 1 }

# 3. .env.local - replace the line or append it.
$envPath = Join-Path $repo ".env.local"
$lines = @()
if (Test-Path $envPath) { $lines = @(Get-Content $envPath -Encoding UTF8) }
$found = $false
$out = @()
foreach ($l in $lines) {
  if ($l -match "^\s*$var=") { $found = $true; $out += "$var=$Key" } else { $out += $l }
}
if (-not $found) { $out += "$var=$Key" }
Set-Content -Path $envPath -Value $out -Encoding UTF8
Write-Host "ok: $var saved to .env.local (local dev)" -ForegroundColor Green

# 4. Vercel.
if (-not $VercelToken) {
  Write-Host ""
  Write-Host "No Vercel token, so the LIVE app does not have this key yet." -ForegroundColor Yellow
  Write-Host "Either re-run with -VercelToken <token>, or paste $var at"
  Write-Host "  https://vercel.com/YOUR-VERCEL-USER/atlas/settings/environment-variables"
  Write-Host "and redeploy (.\scripts\deploy-vercel.ps1 -Token <token>)."
  exit 0
}
$H = @{ Authorization = "Bearer $VercelToken"; "Content-Type" = "application/json" }
$body = @{
  key = $var; value = $Key; type = "encrypted"
  target = @("production", "preview", "development")
} | ConvertTo-Json
Invoke-RestMethod -Uri "https://api.vercel.com/v10/projects/atlas/env?upsert=true" -Method Post -Headers $H -Body $body | Out-Null
Write-Host "ok: $var set on Vercel (production, preview, development)" -ForegroundColor Green

if ($NoDeploy) {
  Write-Host "Skipping the redeploy (-NoDeploy). The live app picks the key up on its next deploy."
  exit 0
}
& (Join-Path $PSScriptRoot "deploy-vercel.ps1") -Token $VercelToken
Write-Host ""
Write-Host "Done. In about a minute: Settings -> Brains -> 'Ping them all' should show $seat answering." -ForegroundColor Green
