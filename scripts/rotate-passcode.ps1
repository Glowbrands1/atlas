# Rotate ATLAS_PASSCODE — the one thing that gates the whole app.
#
#   .\scripts\rotate-passcode.ps1                    # new passcode, stored locally, prints the Vercel step
#   .\scripts\rotate-passcode.ps1 -Token <vercel>    # ...and sets it on Vercel + redeploys, no clicks
#
# WHY THIS EXISTS. A passcode tends to end up written in plain text in notes
# by earlier sessions. This script exists so that
# the value itself can be changed in one command rather
# than by hand in three places.
#
# WHAT IT DOES, IN ORDER
#   1. Generates a new passcode: three groups of four lowercase letters, from a
#      cryptographic RNG (26^12 ≈ 9.5e16; the login limiter allows 8 tries per
#      15 min per IP, so this is not the weak link).
#   2. Writes it to .env.local (gitignored,
#      both on this PC only. Nothing is committed.
#   3. With -Token: upserts ATLAS_PASSCODE on the Vercel project (production,
#      preview, development) and triggers a production redeploy, because the
#      login route reads process.env at request time and Vercel bakes env into
#      the deployment. Without -Token: prints the exact dashboard steps.
#   4. Prints the new passcode ONCE. Copy it into your password manager; it is
#      not shown anywhere else. Existing sessions stay signed in (the session
#      cookie is signed with ATLAS_SESSION_SECRET, not the passcode); the next
#      sign-in needs the new value.
param(
  [string]$Token,
  [switch]$NoDeploy
)
$ErrorActionPreference = 'Stop'
$repo = Split-Path $PSScriptRoot -Parent

# --- 1. generate ---------------------------------------------------------
$alphabet = "abcdefghijklmnopqrstuvwxyz"
$rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
$bytes = New-Object byte[] 12
$rng.GetBytes($bytes)
$chars = foreach ($b in $bytes) { $alphabet[$b % 26] }
$new = -join $chars
$new = "$($new.Substring(0,4))-$($new.Substring(4,4))-$($new.Substring(8,4))"

# --- 2. store locally -----------------------------------------------------
function Set-KeyInFile([string]$path, [string]$key, [string]$value) {
  if (-not (Test-Path -LiteralPath $path)) { Write-Warning "$path not found; skipped"; return }
  $lines = Get-Content -LiteralPath $path
  $found = $false
  $out = foreach ($l in $lines) {
    if ($l -match "^\s*$key=") { $found = $true; "$key=$value" } else { $l }
  }
  if (-not $found) { $out += "$key=$value" }
  Set-Content -LiteralPath $path -Value $out -Encoding utf8
  Write-Output "  stored in $(Split-Path $path -Leaf)"
}
Set-KeyInFile (Join-Path $repo ".env.local") "ATLAS_PASSCODE" $new


# --- 3. Vercel ------------------------------------------------------------
if ($Token) {
  $H = @{ Authorization = "Bearer $Token"; "Content-Type" = "application/json" }
  $base = "https://api.vercel.com"
  $body = @{ key = "ATLAS_PASSCODE"; value = $new; type = "encrypted"; target = @("production","preview","development") } | ConvertTo-Json
  Invoke-RestMethod -Uri "$base/v10/projects/atlas/env?upsert=true" -Method Post -Headers $H -Body $body | Out-Null
  Write-Output "  Vercel env ATLAS_PASSCODE updated"
  if (-not $NoDeploy) {
    $proj = Invoke-RestMethod -Uri "$base/v9/projects/atlas" -Headers $H
    $dep = Invoke-RestMethod -Uri "$base/v13/deployments" -Method Post -Headers $H -Body (@{
      name = "atlas"; project = $proj.id; target = "production"
      gitSource = @{ type = "github"; repo = "YOUR-GITHUB-USER/atlas"; ref = "main" }
    } | ConvertTo-Json -Depth 4)
    Write-Output "  redeploy started: https://$($dep.url)  (about 90 seconds)"
  }
} else {
  Write-Output ""
  Write-Output "No -Token given, so Vercel was not changed. One click to finish:"
  Write-Output "  https://vercel.com/your-vercel-team/atlas/settings/environment-variables"
  Write-Output "  -> ATLAS_PASSCODE -> Edit -> paste the value below -> Save -> Redeploy (Deployments -> ... -> Redeploy)."
  Write-Output "Or re-run with -Token <vercel token> and it does all of that itself."
}

# --- 4. show once ---------------------------------------------------------
Write-Output ""
Write-Output "NEW PASSCODE (shown once, save it now):  $new"
Write-Output ""
