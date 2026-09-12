# Provision the ATLAS project on Vercel via REST (no CLI - the Vercel CLI is
# uninstallable on Owner's network; a corporate proxy blocks its native dependencies).
#
#   .\scripts\provision-vercel.ps1 -Token <vercel token>
#
# Creates/updates project "atlas", links it to the GitHub repo when Vercel's
# GitHub app is installed, uploads every env var from .env.local, and triggers
# the first deployment. Safe to re-run.
param(
  [Parameter(Mandatory = $true)][string]$Token,
  [string]$GithubRepo = "YOUR-GITHUB-USER/atlas",
  [switch]$SkipDeploy
)
$ErrorActionPreference = 'Stop'
$H = @{ Authorization = "Bearer $Token"; "Content-Type" = "application/json" }
$base = "https://api.vercel.com"

function VC($method, $path, $payload) {
  $args = @{ Uri = "$base$path"; Method = $method; Headers = $H }
  if ($payload) { $args.Body = ($payload | ConvertTo-Json -Depth 6) }
  Invoke-RestMethod @args
}

# --- read .env.local ---
$envPath = Join-Path $PSScriptRoot "..\.env.local"
if (-not (Test-Path $envPath)) { throw ".env.local not found - nothing to upload" }
$envMap = @{}
foreach ($line in Get-Content $envPath) {
  if ($line -match '^\s*([A-Z_][A-Z0-9_]*)=(.+)$') { $envMap[$Matches[1]] = $Matches[2].Trim() }
}
if (-not $envMap["DATABASE_URL"] -or $envMap["DATABASE_URL"] -like "*localhost*") {
  Write-Warning "DATABASE_URL is still the localhost placeholder. Run provision-neon.ps1 first, or the build will succeed but every API call will fail."
}

# --- create or fetch the project ---
$linked = $false
try {
  $proj = VC GET "/v9/projects/atlas" $null
  Write-Output "project exists: $($proj.id)"
  if ($proj.link) { $linked = $true }
} catch {
  $created = $false
  try {
    $proj = VC POST "/v11/projects" @{ name = "atlas"; framework = "nextjs"; gitRepository = @{ type = "github"; repo = $GithubRepo } }
    $created = $true; $linked = $true
    Write-Output "project created and linked to $GithubRepo : $($proj.id)"
  } catch {
    Write-Output "could not link the GitHub repo (Vercel's GitHub app is probably not installed on it yet)"
    $proj = VC POST "/v11/projects" @{ name = "atlas"; framework = "nextjs" }
    $created = $true
    Write-Output "project created unlinked: $($proj.id)"
  }
}

# --- production URL (needed for GOOGLE_REDIRECT_BASE) ---
$prodUrl = $null
try {
  $domains = VC GET "/v9/projects/atlas/domains" $null
  $d = $domains.domains | Where-Object { $_.name -like "*.vercel.app" } | Select-Object -First 1
  if ($d) { $prodUrl = "https://$($d.name)" }
} catch {}
if (-not $prodUrl) { $prodUrl = "https://atlas.vercel.app" }
Write-Output "production URL: $prodUrl"

# --- env vars ---
$keys = @("DATABASE_URL","ATLAS_PASSCODE","ANTHROPIC_API_KEY","ATLAS_SESSION_SECRET",
          "CRON_SECRET","GOOGLE_CLIENT_ID","GOOGLE_CLIENT_SECRET","GITHUB_REPO")
$vars = @()
foreach ($k in $keys) { if ($envMap[$k]) { $vars += @{ key = $k; value = $envMap[$k] } } }
# computed / hardening values
$vars += @{ key = "GOOGLE_REDIRECT_BASE";  value = $prodUrl }
$vars += @{ key = "SELF_EDIT_ENABLED";     value = "false" }
$vars += @{ key = "ATLAS_LEGACY_SESSION";  value = "off" }
$vars += @{ key = "VERCEL_PROJECT_ID";     value = $proj.id }

foreach ($v in $vars) {
  try {
    VC POST "/v10/projects/atlas/env?upsert=true" @{
      key = $v.key; value = $v.value; type = "encrypted"
      target = @("production", "preview", "development")
    } | Out-Null
    Write-Output "  env set: $($v.key)"
  } catch { Write-Output "  env FAILED: $($v.key) - $($_.Exception.Message)" }
}

# --- first deployment ---
if ($SkipDeploy) { Write-Output "skipping deploy (-SkipDeploy)"; return }
if (-not $linked) {
  Write-Output ""
  Write-Output "Project is NOT linked to GitHub, so it cannot deploy itself."
  Write-Output "One click to finish: https://vercel.com/YOUR-VERCEL-USER/atlas/settings/git -> Connect Git Repository -> YOUR-GITHUB-USER/atlas"
  Write-Output "After that, any push deploys. Or re-run this script."
  return
}
try {
  $dep = VC POST "/v13/deployments" @{
    name = "atlas"
    project = $proj.id
    target = "production"
    gitSource = @{ type = "github"; repo = $GithubRepo; ref = "main" }
  }
  Write-Output "deployment started: https://$($dep.url)"
  Write-Output "inspect: $($dep.inspectorUrl)"
} catch {
  Write-Output "deploy trigger failed: $($_.Exception.Message)"
  Write-Output "A plain 'git push' will also deploy once the repo is connected."
}
