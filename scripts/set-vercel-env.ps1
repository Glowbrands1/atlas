# Push env vars from .env.local up to Vercel, then redeploy.
#
#   .\scripts\set-vercel-env.ps1 -Token <vercel token>
#   .\scripts\set-vercel-env.ps1 -Token <vercel token> -Keys GITHUB_TOKEN,VERCEL_TOKEN
#   .\scripts\set-vercel-env.ps1 -Token <vercel token> -List      # show what would go, send nothing
#
# WHY THIS EXISTS. s08: ATLAS's own diagnostics reported three subsystems
# down — the self-edit bridge, the deploy hook and every outside council seat
# — and all three were the same shape of problem: an environment variable
# that exists on this PC (or in a password manager) and not in Vercel. The
# fix was "five minutes of clicking in a dashboard", repeated every time a
# key is added. This is that, as one command.
#
# WHAT IT WILL NOT DO. It never invents a value. Every variable it sets is
# one you already put in .env.local, so the secret stays somewhere you
# control and this script is only the courier. Anything missing locally is
# reported and skipped, never guessed.
#
# NOTE ON VERCEL_TOKEN. Vercel does not expose its own API token to the
# running app, so if you want ATLAS's deploy tools to work, VERCEL_TOKEN has
# to be stored as a normal env var like any other. Put it in .env.local
# first, then run this.
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$Token,
  [string[]]$Keys,
  [switch]$List,
  [switch]$NoDeploy
)
$ErrorActionPreference = 'Stop'
$repo = Split-Path $PSScriptRoot -Parent
$H = @{ Authorization = "Bearer $Token"; "Content-Type" = "application/json" }
$base = "https://api.vercel.com"

# The variables worth pushing, in the order they unblock things. Anything you
# name with -Keys overrides this list.
$DEFAULT_KEYS = @(
  # the two ATLAS reported as dead
  "GITHUB_TOKEN", "GITHUB_REPO",
  "VERCEL_TOKEN", "VERCEL_PROJECT_ID", "VERCEL_TEAM_ID",
  # s09: the daily Brokerage holdings importer
  "HOLDINGS_INGEST_SECRET",
  # council seats - any one of these turns the council from three Claude
  # personas into a real one, and re-enables the Devil's Advocate phase
  "GEMINI_API_KEY", "GROQ_API_KEY", "CEREBRAS_API_KEY", "OPENROUTER_API_KEY",
  "PERPLEXITY_API_KEY", "XAI_API_KEY", "DEEPSEEK_API_KEY", "MISTRAL_API_KEY",
  # voice / realtime knobs, if you have set them locally
  "REALTIME_EFFORT", "REALTIME_EAGERNESS", "REALTIME_MODEL"
)

$wanted = if ($Keys) { $Keys } else { $DEFAULT_KEYS }

# --- read .env.local ------------------------------------------------------
$envPath = Join-Path $repo ".env.local"
if (-not (Test-Path -LiteralPath $envPath)) { throw ".env.local not found - nothing to upload" }
$envMap = @{}
foreach ($line in Get-Content -LiteralPath $envPath) {
  if ($line -match '^\s*([A-Z_][A-Z0-9_]*)=(.*)$') {
    $v = $Matches[2].Trim().Trim('"').Trim("'")
    if ($v) { $envMap[$Matches[1]] = $v }
  }
}

$present = @($wanted | Where-Object { $envMap.ContainsKey($_) })
$missing = @($wanted | Where-Object { -not $envMap.ContainsKey($_) })

Write-Output ""
Write-Output "Found locally and ready to push ($($present.Count)):"
foreach ($k in $present) {
  $val = $envMap[$k]
  # Never print a secret. Enough to recognise it, not enough to use it.
  $shown = if ($val.Length -gt 8) { $val.Substring(0, 4) + "..." + $val.Substring($val.Length - 2) } else { "set" }
  Write-Output ("  {0,-22} {1}" -f $k, $shown)
}
if ($missing.Count) {
  Write-Output ""
  Write-Output "Not in .env.local, so not sent ($($missing.Count)):"
  foreach ($k in $missing) { Write-Output "  $k" }
  Write-Output "Add any of these to .env.local and re-run to push them."
}

if ($List) { Write-Output ""; Write-Output "-List given: nothing was sent."; return }
if (-not $present.Count) { Write-Output ""; Write-Output "Nothing to send."; return }

# --- upsert ---------------------------------------------------------------
Write-Output ""
$sent = 0
foreach ($k in $present) {
  try {
    $body = @{
      key = $k; value = $envMap[$k]; type = "encrypted"
      target = @("production", "preview", "development")
    } | ConvertTo-Json
    Invoke-RestMethod -Uri "$base/v10/projects/atlas/env?upsert=true" -Method Post -Headers $H -Body $body | Out-Null
    Write-Output "  set: $k"
    $sent++
  } catch {
    Write-Output "  FAILED: $k - $($_.Exception.Message)"
  }
}

# --- redeploy -------------------------------------------------------------
# Vercel bakes env into a deployment, so a variable that is saved but not
# redeployed is a variable the running app cannot see. That gap is exactly
# how "I added the token" and "it still says not configured" coexist.
if ($NoDeploy) {
  Write-Output ""
  Write-Output "$sent variable(s) set. -NoDeploy given, so the running app still has the OLD values."
  Write-Output "Redeploy from the Vercel dashboard, or push any commit, to pick them up."
  return
}
try {
  $proj = Invoke-RestMethod -Uri "$base/v9/projects/atlas" -Headers $H
  $dep = Invoke-RestMethod -Uri "$base/v13/deployments" -Method Post -Headers $H -Body (@{
    name = "atlas"; project = $proj.id; target = "production"
    gitSource = @{ type = "github"; repo = "YOUR-GITHUB-USER/atlas"; ref = "main" }
  } | ConvertTo-Json -Depth 4)
  Write-Output ""
  Write-Output "$sent variable(s) set. Redeploy started: https://$($dep.url)"
  Write-Output "Give it ~90 seconds, then ask ATLAS to run Dave - the checks that were failing should flip."
} catch {
  Write-Output ""
  Write-Output "$sent variable(s) set, but the redeploy could not be triggered: $($_.Exception.Message)"
  Write-Output "Push any commit, or hit Redeploy in the Vercel dashboard, to pick them up."
}

