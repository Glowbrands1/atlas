# Give ATLAS her hands back — one command, start to finish.
#
#   .\scripts\connect-atlas.ps1
#
# WHAT THIS REPLACES. s08 left Owner six steps across three websites: make a
# GitHub token, make a Vercel token, paste both into .env.local, upload them,
# redeploy, then check whether it worked. Every one of those is a place to
# stop halfway. This asks for the two values, verifies each one BEFORE saving
# it, does everything else itself, and then proves the result by reading the
# live site rather than by claiming success.
#
# WHY IT ASKS INSTEAD OF FINDING. Creating an API token requires being signed
# in as Owner on github.com and vercel.com. That is their to do and no script
# can do it for them — so the two minutes this cannot remove are the two
# minutes at the top, and everything after them is removed.
#
# WHAT IT WILL NOT DO
#   - It never invents, guesses or reuses a credential. There is an older,
#     broad GitHub token on this PC used for command-line work (repo +
#     workflow scope across EVERY repo). It is deliberately not offered as a
#     default here: this token goes into a cloud environment that ATLAS's own
#     self-edit tools read, and that job wants a key scoped to one repo.
#   - It never echoes a secret to the screen or writes one to a log.
#   - It refuses a token that does not work, rather than saving it and
#     letting Dave report the failure days later.
#
# Safe to re-run. Skip any prompt with Enter to leave that value alone.
[CmdletBinding()]
param(
  [switch]$SkipCouncil,
  [switch]$NoDeploy
)
$ErrorActionPreference = 'Stop'
$repo = Split-Path $PSScriptRoot -Parent
$envPath = Join-Path $repo ".env.local"
$base = "https://api.vercel.com"
$PROD = "https://your-atlas.vercel.app"

function Ask-Secret([string]$prompt) {
  $s = Read-Host -Prompt $prompt -AsSecureString
  $b = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)
  try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($b).Trim() }
  finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b) }
}

function Set-EnvKey([string]$key, [string]$value) {
  $lines = if (Test-Path -LiteralPath $envPath) { @(Get-Content -LiteralPath $envPath) } else { @() }
  $found = $false
  $out = foreach ($l in $lines) {
    if ($l -match "^\s*$key=") { $found = $true; "$key=$value" } else { $l }
  }
  if (-not $found) { $out = @($out) + "$key=$value" }
  Set-Content -LiteralPath $envPath -Value $out -Encoding utf8
}

function Get-EnvKey([string]$key) {
  if (-not (Test-Path -LiteralPath $envPath)) { return $null }
  foreach ($l in Get-Content -LiteralPath $envPath) {
    if ($l -match "^\s*$key=(.*)$") { return $Matches[1].Trim().Trim('"').Trim("'") }
  }
  return $null
}

Write-Host ""
Write-Host "ATLAS — connect her hands" -ForegroundColor Cyan
Write-Host "Two tokens. Each is checked before it is saved. Enter alone skips a step."
Write-Host ""

# ── 1. GitHub ─────────────────────────────────────────────────────────────
Write-Host "1/3  GitHub — lets ATLAS read and commit her own code" -ForegroundColor Cyan
Write-Host "     Make one here (fine-grained, repo YOUR-GITHUB-USER/atlas, Contents: Read and write):"
Write-Host "     https://github.com/settings/personal-access-tokens/new"
$gh = Ask-Secret "     Paste the GitHub token (or Enter to skip)"
if ($gh) {
  try {
    $h = @{ Authorization = "Bearer $gh"; "User-Agent" = "atlas-connect"; Accept = "application/vnd.github+json" }
    # Does it work, and can it actually see THIS repo? A token that
    # authenticates but cannot read the repo passes a naive check and fails
    # every self-edit.
    $repoInfo = Invoke-RestMethod -Uri "https://api.github.com/repos/YOUR-GITHUB-USER/atlas" -Headers $h -TimeoutSec 30
    $canWrite = $repoInfo.permissions.push
    Set-EnvKey "GITHUB_TOKEN" $gh
    Set-EnvKey "GITHUB_REPO" "YOUR-GITHUB-USER/atlas"
    if ($canWrite) {
      Write-Host "     ok — reads YOUR-GITHUB-USER/atlas and has write access. Saved." -ForegroundColor Green
    } else {
      Write-Host "     SAVED, BUT READ-ONLY — ATLAS can read her code and cannot commit." -ForegroundColor Yellow
      Write-Host "     Re-issue with Contents: Read and write, then re-run this script." -ForegroundColor Yellow
    }
  } catch {
    Write-Host "     REFUSED — that token could not open YOUR-GITHUB-USER/atlas, so it was NOT saved." -ForegroundColor Red
    Write-Host "     ($($_.Exception.Message))" -ForegroundColor Red
    $gh = $null
  }
} else { Write-Host "     skipped" }
Write-Host ""

# ── 2. Vercel ─────────────────────────────────────────────────────────────
Write-Host "2/3  Vercel — lets anything ATLAS writes actually ship" -ForegroundColor Cyan
Write-Host "     Make one here (any scope, no expiry needed):"
Write-Host "     https://vercel.com/account/tokens"
$vc = Ask-Secret "     Paste the Vercel token (or Enter to use a saved one)"
if (-not $vc) { $vc = Get-EnvKey "VERCEL_TOKEN" }
if (-not $vc) {
  Write-Host "     No Vercel token, so nothing can be uploaded. Re-run when you have one." -ForegroundColor Yellow
  Write-Host ""
  return
}
try {
  $VH = @{ Authorization = "Bearer $vc"; "Content-Type" = "application/json" }
  $me = Invoke-RestMethod -Uri "$base/v2/user" -Headers $VH -TimeoutSec 30
  $proj = Invoke-RestMethod -Uri "$base/v9/projects/atlas" -Headers $VH -TimeoutSec 30
  Set-EnvKey "VERCEL_TOKEN" $vc
  Set-EnvKey "VERCEL_PROJECT_ID" $proj.id
  Write-Host "     ok — signed in as $($me.user.username), project atlas found. Saved." -ForegroundColor Green
} catch {
  Write-Host "     REFUSED — that Vercel token did not work, so it was NOT saved." -ForegroundColor Red
  Write-Host "     ($($_.Exception.Message))" -ForegroundColor Red
  Write-Host ""
  return
}
Write-Host ""

# ── 3. One council seat (optional, free) ──────────────────────────────────
if (-not $SkipCouncil) {
  Write-Host "3/3  A council seat — optional, free, 2 minutes" -ForegroundColor Cyan
  Write-Host "     Right now the council is Claude arguing with itself, and the"
  Write-Host "     Devil's Advocate phase cannot run at all (it needs a non-Claude model)."
  Write-Host "     Free key, no card: https://console.groq.com/keys"
  $groq = Ask-Secret "     Paste a Groq key (or Enter to skip)"
  if ($groq) {
    try {
      Invoke-RestMethod -Uri "https://api.groq.com/openai/v1/models" -Headers @{ Authorization = "Bearer $groq" } -TimeoutSec 30 | Out-Null
      Set-EnvKey "GROQ_API_KEY" $groq
      Write-Host "     ok — key works. Saved." -ForegroundColor Green
    } catch {
      Write-Host "     REFUSED — that Groq key did not work, so it was NOT saved." -ForegroundColor Red
    }
  } else { Write-Host "     skipped" }
  Write-Host ""
}

# ── Upload + redeploy ─────────────────────────────────────────────────────
Write-Host "Uploading to Vercel..." -ForegroundColor Cyan
$push = @("GITHUB_TOKEN", "GITHUB_REPO", "VERCEL_TOKEN", "VERCEL_PROJECT_ID", "GROQ_API_KEY", "HOLDINGS_INGEST_SECRET")
$sent = 0
foreach ($k in $push) {
  $v = Get-EnvKey $k
  if (-not $v) { continue }
  try {
    $body = @{ key = $k; value = $v; type = "encrypted"; target = @("production", "preview", "development") } | ConvertTo-Json
    Invoke-RestMethod -Uri "$base/v10/projects/atlas/env?upsert=true" -Method Post -Headers $VH -Body $body | Out-Null
    Write-Host "  set: $k" -ForegroundColor Green
    $sent++
  } catch { Write-Host "  FAILED: $k - $($_.Exception.Message)" -ForegroundColor Red }
}

if ($NoDeploy) {
  Write-Host ""
  Write-Host "$sent variable(s) set. -NoDeploy given, so the LIVE app still has the old values." -ForegroundColor Yellow
  return
}

# Vercel bakes env into a deployment, so a variable that is saved but not
# redeployed is one the running app cannot see. That gap is exactly how
# "I added the token" and "it still says not configured" coexist.
Write-Host ""
Write-Host "Redeploying so the running app can see them..." -ForegroundColor Cyan
try {
  $dep = Invoke-RestMethod -Uri "$base/v13/deployments" -Method Post -Headers $VH -Body (@{
    name = "atlas"; project = $proj.id; target = "production"
    gitSource = @{ type = "github"; repo = "YOUR-GITHUB-USER/atlas"; ref = "main" }
  } | ConvertTo-Json -Depth 4)
  Write-Host "  started: https://$($dep.url)" -ForegroundColor Green
} catch {
  Write-Host "  could not trigger it: $($_.Exception.Message)" -ForegroundColor Red
  Write-Host "  Push any commit, or hit Redeploy in the dashboard." -ForegroundColor Yellow
  return
}

# ── Prove it, rather than claim it ────────────────────────────────────────
Write-Host ""
Write-Host "Waiting for the build (about 90 seconds), then checking the live site..." -ForegroundColor Cyan
$ok = $false
for ($i = 0; $i -lt 20; $i++) {
  Start-Sleep -Seconds 15
  try {
    $r = Invoke-RestMethod -Uri "$PROD/api/beat" -TimeoutSec 30
    if ($r.ok) { $ok = $true; break }
  } catch { }
  Write-Host "  ...still building" -ForegroundColor DarkGray
}

Write-Host ""
if ($ok) {
  Write-Host "LIVE and healthy — version $($r.version)." -ForegroundColor Green
} else {
  Write-Host "The build did not report healthy in five minutes. Check the Vercel dashboard." -ForegroundColor Yellow
}
Write-Host ""
Write-Host "Last step, and it is the real test: ask ATLAS to run Dave." -ForegroundColor Cyan
Write-Host "  'Self-edit bridge' and 'Deploy hook' should now say ok rather than warn."
Write-Host "  If either still warns, the token saved but the redeploy missed it - re-run this."
Write-Host ""

