# End-to-end smoke test against a deployed ATLAS.
#
#   .\scripts\smoke-test.ps1 -BaseUrl https://atlas-....vercel.app
#
# Proves the deployment actually works rather than merely building: the public
# heartbeat answers, the passcode gate rejects a wrong code and accepts the real
# one, and an authenticated read returns live data from Neon.
# Does NOT spend Anthropic credit - no chat turn is sent.
param(
  [Parameter(Mandatory = $true)][string]$BaseUrl
)
$ErrorActionPreference = 'Continue'
$BaseUrl = $BaseUrl.TrimEnd('/')
$pass = $null
foreach ($line in Get-Content (Join-Path $PSScriptRoot "..\.env.local")) {
  if ($line -match '^\s*ATLAS_PASSCODE=(.+)$') { $pass = $Matches[1].Trim() }
}
if (-not $pass) { throw "ATLAS_PASSCODE not found in .env.local" }

# a.117 - identify this script as a script.
#
# Without the header, step 4 (a deliberately wrong passcode) and step 5 (the
# real one) look exactly like someone guessing their way in, and every smoke
# test sends Owner a push, a text and an email saying a new person signed in.
# With it, both are logged as a gate self-test and an automated sign-in, and
# neither alerts. The secret is ATLAS_AUTOMATION_SECRET when set, else
# CRON_SECRET - the same order src/lib/login-trust.ts uses.
$autoSecret = $null
foreach ($line in Get-Content (Join-Path $PSScriptRoot "..\.env.local")) {
  if ($line -match '^\s*ATLAS_AUTOMATION_SECRET=(.+)$') { $autoSecret = $Matches[1].Trim() }
}
if (-not $autoSecret) {
  foreach ($line in Get-Content (Join-Path $PSScriptRoot "..\.env.local")) {
    if ($line -match '^\s*CRON_SECRET=(.+)$') { $autoSecret = $Matches[1].Trim() }
  }
}
$autoHeaders = @{}
if ($autoSecret) { $autoHeaders["x-atlas-automation"] = $autoSecret }
else { Write-Output "  note: no automation secret found - this run WILL alert the Owner" }

$fail = 0
function Check($name, $ok, $detail) {
  if ($ok) { Write-Output "  PASS  $name  $detail" }
  else { Write-Output "  FAIL  $name  $detail"; $script:fail++ }
}

Write-Output "smoke test: $BaseUrl"

# 1. public heartbeat
try {
  $r = Invoke-WebRequest "$BaseUrl/api/beat" -UseBasicParsing -TimeoutSec 90
  Check "public /api/beat" ($r.StatusCode -eq 200) "HTTP $($r.StatusCode)"
} catch { Check "public /api/beat" $false $_.Exception.Message }

# 2. login page reachable without auth
try {
  $r = Invoke-WebRequest "$BaseUrl/login" -UseBasicParsing -TimeoutSec 60
  Check "/login reachable" ($r.StatusCode -eq 200) "HTTP $($r.StatusCode)"
} catch { Check "/login reachable" $false $_.Exception.Message }

# 3. protected route refuses anonymous access
try {
  Invoke-WebRequest "$BaseUrl/api/status" -UseBasicParsing -TimeoutSec 60 | Out-Null
  Check "/api/status refuses anonymous" $false "returned 200 - the gate is OPEN"
} catch {
  $code = $_.Exception.Response.StatusCode.value__
  Check "/api/status refuses anonymous" ($code -eq 401) "HTTP $code"
}

# 4. wrong passcode rejected
try {
  Invoke-WebRequest "$BaseUrl/api/login" -Method Post -UseBasicParsing -TimeoutSec 60 `
    -ContentType "application/json" -Headers $autoHeaders `
    -Body (@{ passcode = "definitely-not-it" } | ConvertTo-Json) | Out-Null
  Check "wrong passcode rejected" $false "accepted a bad passcode"
} catch {
  $code = $_.Exception.Response.StatusCode.value__
  Check "wrong passcode rejected" ($code -ge 400) "HTTP $code"
}

# 5. real passcode accepted, session cookie issued
$session = New-Object Microsoft.PowerShell.Commands.WebRequestSession
try {
  $r = Invoke-WebRequest "$BaseUrl/api/login" -Method Post -UseBasicParsing -TimeoutSec 60 `
    -ContentType "application/json" -Headers $autoHeaders `
    -Body (@{ passcode = $pass } | ConvertTo-Json) -WebSession $session
  $ck = $session.Cookies.GetCookies($BaseUrl) | Where-Object { $_.Name -eq "atlas_session" }
  Check "login with real passcode" ($r.StatusCode -eq 200 -and $ck) "HTTP $($r.StatusCode), cookie $(if($ck){'set'}else{'MISSING'})"
} catch { Check "login with real passcode" $false $_.Exception.Message }

# 6. authenticated read returns live database data
try {
  $r = Invoke-RestMethod "$BaseUrl/api/status" -WebSession $session -TimeoutSec 90
  $j = $r | ConvertTo-Json -Depth 4 -Compress
  Check "/api/status authenticated" $true ($j.Substring(0, [Math]::Min(300, $j.Length)))
} catch { Check "/api/status authenticated" $false $_.Exception.Message }

Write-Output ""
if ($fail -eq 0) { Write-Output "ALL CHECKS PASSED" } else { Write-Output "$fail CHECK(S) FAILED" }
exit $fail
