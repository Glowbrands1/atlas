# Provision the ATLAS database on Neon via REST (no CLI - neonctl is
# uninstallable on Owner's network; a corporate proxy blocks its native dependencies).
#
#   .\scripts\provision-neon.ps1 -ApiKey <neon api key>
#
# Creates the "atlas" project if absent, then writes both connection strings
# into .env.local without printing them:
#   DATABASE_URL           pooled   (what the serverless app should use)
#   DATABASE_URL_UNPOOLED  direct   (what pg_dump/backup scripts require)
# Safe to re-run - an existing project is reused, never recreated.
param([Parameter(Mandatory = $true)][string]$ApiKey)
$ErrorActionPreference = 'Stop'
$H = @{ Authorization = "Bearer $ApiKey"; "Content-Type" = "application/json" }
$base = "https://console.neon.tech/api/v2"

# Neon requires an org_id on these calls now; discover it rather than hardcoding.
$org = (Invoke-RestMethod "$base/users/me/organizations" -Headers $H).organizations | Select-Object -First 1
if (-not $org) { throw "no Neon organization found for this API key" }
Write-Output "org: $($org.id) (plan: $($org.plan))"

$existing = (Invoke-RestMethod "$base/projects?org_id=$($org.id)" -Headers $H).projects | Where-Object { $_.name -eq "atlas" }
if ($existing) {
  $proj = $existing[0]
  Write-Output "reusing Neon project 'atlas' ($($proj.id))"
} else {
  $body = @{ project = @{ name = "atlas"; org_id = $org.id } } | ConvertTo-Json -Depth 4
  $r = Invoke-RestMethod "$base/projects" -Method Post -Headers $H -Body $body
  $proj = $r.project
  Write-Output "created Neon project 'atlas' ($($proj.id)) in $($proj.region_id), Postgres $($proj.pg_version)"
  Start-Sleep -Seconds 3
}

# discover branch / database / role
$branch = (Invoke-RestMethod "$base/projects/$($proj.id)/branches" -Headers $H).branches |
          Where-Object { $_.default -eq $true -or $_.primary -eq $true } | Select-Object -First 1
if (-not $branch) { $branch = (Invoke-RestMethod "$base/projects/$($proj.id)/branches" -Headers $H).branches[0] }
$dbName = ((Invoke-RestMethod "$base/projects/$($proj.id)/branches/$($branch.id)/databases" -Headers $H).databases | Select-Object -First 1).name
$role = ((Invoke-RestMethod "$base/projects/$($proj.id)/branches/$($branch.id)/roles" -Headers $H).roles | Select-Object -First 1).name
Write-Output "branch=$($branch.name) database=$dbName role=$role"

function Get-Uri([bool]$pooled) {
  $q = "database_name=$dbName&role_name=$role&branch_id=$($branch.id)&pooled=$($pooled.ToString().ToLower())"
  (Invoke-RestMethod "$base/projects/$($proj.id)/connection_uri?$q" -Headers $H).uri
}
$pooledUri = Get-Uri $true
$directUri = Get-Uri $false

# write into .env.local, replacing or appending, without echoing values
$envPath = Join-Path $PSScriptRoot "..\.env.local"
$t = [IO.File]::ReadAllText($envPath)
if ($t -match "(?m)^DATABASE_URL=") { $t = [regex]::Replace($t, "(?m)^DATABASE_URL=.*$", "DATABASE_URL=$pooledUri") }
else { $t = $t.TrimEnd() + "`nDATABASE_URL=$pooledUri" }
if ($t -match "(?m)^DATABASE_URL_UNPOOLED=") { $t = [regex]::Replace($t, "(?m)^DATABASE_URL_UNPOOLED=.*$", "DATABASE_URL_UNPOOLED=$directUri") }
else { $t = $t.TrimEnd() + "`nDATABASE_URL_UNPOOLED=$directUri`n" }
[IO.File]::WriteAllText($envPath, $t, (New-Object System.Text.UTF8Encoding($false)))

Write-Output "DATABASE_URL + DATABASE_URL_UNPOOLED written to .env.local (values not shown)"
Write-Output "host: $(([uri]$pooledUri).Host)"
Write-Output "next: .\scripts\setup-db.ps1"
