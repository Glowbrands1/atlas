# Build the ATLAS database from an empty Neon project.
# Run after provision-neon.ps1. Loads .env.local, then:
#   drizzle-kit push  ->  pgvector migration  ->  seed
#
# Uses DATABASE_URL_UNPOOLED for DDL when present: schema changes and
# CREATE EXTENSION want a direct connection, not the pooler.
$ErrorActionPreference = 'Stop'
$repo = Split-Path $PSScriptRoot -Parent
Set-Location $repo
# Node.js must be on PATH (nodejs.org)
foreach ($line in Get-Content ".env.local") {
  if ($line -match '^\s*([A-Z_][A-Z0-9_]*)=(.+)$') { Set-Item "env:$($Matches[1])" $Matches[2].Trim() }
}
if (-not $env:DATABASE_URL -or $env:DATABASE_URL -like "*localhost*") {
  throw "DATABASE_URL in .env.local is not a real database - run provision-neon.ps1 first"
}
if ($env:DATABASE_URL_UNPOOLED) { $env:DATABASE_URL = $env:DATABASE_URL_UNPOOLED }
Write-Output "target host: $(([uri]$env:DATABASE_URL).Host)"

Write-Output "`n== drizzle-kit push =="
& .\node_modules\.bin\drizzle-kit.cmd push --force
if ($LASTEXITCODE -ne 0) { throw "drizzle-kit push failed" }

Write-Output "`n== pgvector + embedding columns =="
& .\node_modules\.bin\tsx.cmd scripts/apply-sql.ts drizzle/0004_embeddings.sql
if ($LASTEXITCODE -ne 0) { throw "embeddings migration failed" }

Write-Output "`n== seed =="
& .\node_modules\.bin\tsx.cmd src/db/seed.ts
if ($LASTEXITCODE -ne 0) { throw "seed failed" }

Write-Output "`nDatabase ready."
Write-Output "Optional next: npx tsx src/db/ingest-questionnaire.ts QUESTIONNAIRE.md (after Owner fills it)"
