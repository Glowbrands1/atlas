# Deploy ATLAS to Vercel straight from local files - no Git connection required.
#
#   .\scripts\deploy-vercel.ps1 -Token <vercel token>
#
# Vercel's usual flow is "connect the GitHub repo and push", but that needs
# Vercel's GitHub app installed on the repo, which is a click only Owner can
# make. The file-upload API needs nothing but the token, so this gets the first
# deployment live immediately. Uploads exactly the git-tracked files, so
# .gitignore still decides what ships (no .env.local, no node_modules).
param(
  [Parameter(Mandatory = $true)][string]$Token,
  [string]$ProjectName = "atlas",
  [ValidateSet("production", "staging")][string]$Target = "production"
)
$ErrorActionPreference = 'Stop'
$repo = Split-Path $PSScriptRoot -Parent
Set-Location $repo

$files = git ls-files
Write-Output "uploading $($files.Count) tracked files..."

$sha1 = [System.Security.Cryptography.SHA1]::Create()
$manifest = @()
$n = 0
foreach ($rel in $files) {
  $full = Join-Path $repo $rel
  if (-not (Test-Path -LiteralPath $full)) { continue }
  $bytes = [IO.File]::ReadAllBytes($full)
  $digest = ($sha1.ComputeHash($bytes) | ForEach-Object { $_.ToString("x2") }) -join ""

  $req = [System.Net.HttpWebRequest]::Create("https://api.vercel.com/v2/files")
  $req.Method = "POST"
  $req.Headers.Add("Authorization", "Bearer $Token")
  $req.Headers.Add("x-vercel-digest", $digest)
  $req.ContentType = "application/octet-stream"
  $req.ContentLength = $bytes.Length
  $req.Timeout = 120000
  try {
    $s = $req.GetRequestStream(); $s.Write($bytes, 0, $bytes.Length); $s.Close()
    $req.GetResponse().Close()
  } catch {
    throw "upload failed for $rel : $($_.Exception.Message)"
  }
  $manifest += @{ file = ($rel -replace '\\', '/'); sha = $digest; size = $bytes.Length }
  $n++
  if ($n % 50 -eq 0) { Write-Output "  $n/$($files.Count)" }
}
Write-Output "  $n/$($files.Count) uploaded"

$body = @{
  name           = $ProjectName
  project        = $ProjectName
  target         = $Target
  files          = $manifest
  projectSettings = @{ framework = "nextjs" }
} | ConvertTo-Json -Depth 6 -Compress

Write-Output "creating deployment..."
$dep = Invoke-RestMethod "https://api.vercel.com/v13/deployments" -Method Post `
  -Headers @{ Authorization = "Bearer $Token"; "Content-Type" = "application/json" } -Body $body

Write-Output "deployment: https://$($dep.url)"
Write-Output "inspect:    $($dep.inspectorUrl)"
Write-Output "id:         $($dep.id)"
$dep.id | Out-File (Join-Path $repo ".last-deployment.txt") -Encoding ascii -NoNewline
