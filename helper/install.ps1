<#
  Installs the A.T.L.A.S. Windows helper.

  Writes a config, arranges for the daemon to start at logon, and starts it now.
  No admin rights are needed: it runs as you, which is the point - the helper
  should have exactly your permissions and no more.

  Two ways to start at logon, tried in order:
    1. A per-user Scheduled Task. Preferred: it restarts the daemon if it dies.
    2. A hidden launcher in your Startup folder. Fallback for locked-down
       machines (corporate group policy often denies Task Scheduler with
       "Access is denied" - HRESULT 0x80070005 - even for a per-user task).
       No auto-restart, but it survives a policy that blocks tasks entirely.

      .\install.ps1 -BaseUrl https://your-atlas.vercel.app -Secret <HELPER_SECRET>

  Force the Startup-folder method even where a task would work:  -UseStartupFolder

  The secret must match HELPER_SECRET in the Vercel project. Until it is set on
  BOTH sides the server refuses helper traffic, which is the intended default.

  Uninstall:  .\install.ps1 -Uninstall   (removes whichever method is present)
#>
[CmdletBinding()]
param(
  [string]$BaseUrl,
  [string]$Secret,
  [string[]]$AllowedRoots,
  [int]$DevtoolsPort = 9222,
  [switch]$UseStartupFolder,
  [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'
$TaskName = "ATLAS Helper"
$Root = Join-Path $env:USERPROFILE ".atlas-helper"
$ConfigPath = Join-Path $Root "config.json"
$Script = Join-Path $PSScriptRoot "atlas-helper.ps1"
$StartupDir = [Environment]::GetFolderPath('Startup')
$StartupLauncher = Join-Path $StartupDir "atlas-helper.vbs"

if ($Uninstall) {
  $removed = $false
  try {
    if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
      Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
      Write-Host "Removed the '$TaskName' scheduled task."
      $removed = $true
    }
  } catch { }
  if (Test-Path -LiteralPath $StartupLauncher) {
    Remove-Item -LiteralPath $StartupLauncher -Force
    Write-Host "Removed the Startup-folder launcher."
    $removed = $true
  }
  # Stop a running daemon so uninstall takes effect now, not just next logon.
  Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -like "*atlas-helper.ps1*" } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  if (-not $removed) { Write-Host "Nothing to remove (no task, no Startup launcher)." }
  Write-Host "Config and audit log left in $Root - delete that folder if you want them gone too."
  return
}

if (-not $BaseUrl) { $BaseUrl = Read-Host "ATLAS server URL (e.g. https://your-atlas.vercel.app)" }
if (-not $Secret) {
  $sec = Read-Host "HELPER_SECRET (must match the value in Vercel)" -AsSecureString
  $Secret = [Runtime.InteropServices.Marshal]::PtrToStringAuto(
    [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec))
}
if (-not $AllowedRoots -or $AllowedRoots.Count -eq 0) {
  # Default: the home folder. Wide enough to be useful, and still excludes
  # C:\Windows, Program Files and every other user's profile.
  $AllowedRoots = @($env:USERPROFILE)
}

New-Item -ItemType Directory -Force -Path $Root | Out-Null

@{
  baseUrl        = $BaseUrl.TrimEnd('/')
  secret         = $Secret
  root           = $Root
  allowedRoots   = @($AllowedRoots)
  pollSeconds    = 3
  maxOutputChars = 100000
  devtoolsPort   = $DevtoolsPort
} | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $ConfigPath -Encoding UTF8

# The config holds a bearer token, so take it out of the "Users can read"
# default and leave it readable only by this account.
try {
  icacls $ConfigPath /inheritance:r /grant:r "$($env:USERNAME):(R,W)" | Out-Null
  Write-Host "Locked $ConfigPath down to your account."
} catch {
  Write-Warning "Could not tighten permissions on $ConfigPath - it contains your helper secret, so check it by hand."
}

if (-not (Test-Path -LiteralPath $Script)) { throw "atlas-helper.ps1 not found next to this installer." }

# The exact command both start methods run: PowerShell, hidden, no profile.
$psArgs = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$Script`""

# --- start-at-logon: try a Scheduled Task, fall back to the Startup folder ---
$method = $null

if (-not $UseStartupFolder) {
  try {
    $action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument $psArgs
    $trigger = New-ScheduledTaskTrigger -AtLogOn
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
      -StartWhenAvailable -RestartInterval (New-TimeSpan -Minutes 1) -RestartCount 999
    try { Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue } catch {}
    Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings `
      -Description "Lets A.T.L.A.S. act on this PC. Outbound HTTPS only; no inbound ports." -ErrorAction Stop | Out-Null
    Start-ScheduledTask -TaskName $TaskName
    $method = "task"
    Write-Host "Registered the '$TaskName' scheduled task (starts at logon, auto-restarts)."
  } catch {
    Write-Warning "Scheduled Task was refused ($($_.Exception.Message.Trim())). Falling back to the Startup folder."
  }
}

if (-not $method) {
  # A .vbs launcher runs the daemon with a hidden window (WScript.Shell.Run
  # style 0) so there is no console flash at logon. If a stale Scheduled Task
  # exists from a prior install, drop it so the daemon does not start twice.
  try { Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue } catch {}
  $vbs = @"
' A.T.L.A.S. helper - starts the daemon hidden at logon. Delete this file to stop.
CreateObject("WScript.Shell").Run "powershell.exe $($psArgs.Replace('"','""'))", 0, False
"@
  Set-Content -LiteralPath $StartupLauncher -Value $vbs -Encoding ASCII
  # Start it now for this session, hidden, without waiting on it.
  Start-Process -FilePath "powershell.exe" -ArgumentList $psArgs -WindowStyle Hidden | Out-Null
  $method = "startup"
  Write-Host "Installed a Startup-folder launcher (starts at logon):"
  Write-Host "  $StartupLauncher"
}

Write-Host ""
Write-Host "Started. Check it worked:" -ForegroundColor Green
Write-Host "  ask ATLAS 'is my PC connected?' - she calls pc_status"
Write-Host "  or read:  $Root\audit.log"
Write-Host ""
Write-Host "Allowed folders: $($AllowedRoots -join '; ')"
Write-Host "To stop it touching anything:  New-Item '$Root\OFF' -ItemType File"
Write-Host "To resume:                     Remove-Item '$Root\OFF'"
if ($method -eq "startup") {
  Write-Host "Note: the Startup-folder method does not auto-restart the daemon if it" -ForegroundColor Yellow
  Write-Host "      crashes; it will come back at your next logon. Re-run this script to restart now."
}
Write-Host ""
Write-Host "Browser control (optional) needs Chrome or Edge started once with:" -ForegroundColor Yellow
Write-Host "  chrome.exe --remote-debugging-port=$DevtoolsPort"
Write-Host "Without it, file, shell and screenshot still work; only pc_browser is dark."
