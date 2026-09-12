<#
  A.T.L.A.S. Helper - Windows daemon.

  ATLAS cannot reach this PC directly. This script LONG-POLLS the server for
  work, runs it locally with the Owner's own permissions, and posts the result
  back. Nothing listens on a port here: every connection is OUTBOUND https,
  authenticated with HELPER_SECRET. There is no inbound attack surface.

  It is the Windows counterpart to the macOS daemon the project was built
  against, and speaks exactly the wire protocol src/lib/helper.ts expects:

      POST /api/helper  { op: "next" }
        -> null, or { id, kind, args }
      POST /api/helper  { op: "result", id, ok, result }

  Kinds handled: fs.list, fs.read, fs.write, shell, powershell, browser,
  screenshot, kill.

  Safety, in the order it applies:
    1. The OFF kill-file. If <root>\OFF exists the daemon takes no work at all.
       ATLAS sets it via pc_kill; you clear it by deleting the file.
    2. The folder allow-list. File operations are confined to AllowedRoots AND
       refused for credential/secret stores even inside them (Resolve-Safe +
       Test-Sensitive). Enforced on the RESOLVED path, so "..\..\Windows"
       cannot escape.
    3. The no-undo command list. Be clear about where this lives: destructive
       shell/powershell commands are refused by src/lib/toolguard.ts on the
       SERVER, before a command is ever queued - the daemon itself runs what it
       is handed. That single gate is sufficient today only because the sole
       path that enqueues PC work (runOnPc, via the tools dispatch in
       src/lib/tools.ts) passes through toolguard first, and the /api/helper
       route accepts only claim/submit, never an enqueue. It is one gate, not
       two; do not add an enqueue path that skips toolguard.
    4. Everything is appended to <root>\audit.log before it runs.

  Usage:
      .\atlas-helper.ps1                 # run in the foreground, Ctrl+C to stop
      .\atlas-helper.ps1 -Once           # single poll, for testing
      .\atlas-helper.ps1 -Verbose        # echo each command as it runs
#>
[CmdletBinding()]
param(
  [string]$ConfigPath = (Join-Path $env:USERPROFILE ".atlas-helper\config.json"),
  [switch]$Once
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

# ── Configuration ────────────────────────────────────────────────────────
if (-not (Test-Path -LiteralPath $ConfigPath)) {
  Write-Error "No config at $ConfigPath. Run install.ps1 first."
  exit 1
}
$cfg = Get-Content -LiteralPath $ConfigPath -Raw | ConvertFrom-Json
$BaseUrl = $cfg.baseUrl.TrimEnd('/')
$Secret = $cfg.secret
$Root = if ($cfg.root) { $cfg.root } else { Join-Path $env:USERPROFILE ".atlas-helper" }
$AllowedRoots = @($cfg.allowedRoots | ForEach-Object { [IO.Path]::GetFullPath($_) })
$PollSeconds = if ($cfg.pollSeconds) { [int]$cfg.pollSeconds } else { 3 }
$MaxOutput = if ($cfg.maxOutputChars) { [int]$cfg.maxOutputChars } else { 100000 }

New-Item -ItemType Directory -Force -Path $Root | Out-Null
$AuditLog = Join-Path $Root "audit.log"
$KillFile = Join-Path $Root "OFF"

function Write-Audit([string]$msg) {
  $line = "{0}  {1}" -f (Get-Date -Format "o"), $msg
  Add-Content -LiteralPath $AuditLog -Value $line -Encoding UTF8
  Write-Verbose $line
}

function Clip([string]$s) {
  if ($null -eq $s) { return "" }
  if ($s.Length -le $MaxOutput) { return $s }
  return $s.Substring(0, $MaxOutput) + "`n...[truncated at $MaxOutput chars]"
}

# ── Path safety ──────────────────────────────────────────────────────────
# Two gates, both on the RESOLVED path:
#   1. It must sit inside an allowed root.
#   2. It must not be a credential store, even one INSIDE an allowed root.
#
# Gate 2 exists because the default allowed root is the whole user profile,
# which is wide enough to be useful and therefore also contains this daemon's
# own secret, the user's SSH and cloud keys, .env files and browser password
# stores. Confining to the profile is not the same as being safe to read every
# byte of it. A read of the daemon's own config would hand the server back the
# bearer token that authenticates the daemon - gratuitous, so it is refused
# here rather than trusted not to be asked for.
$script:SensitiveLeafPatterns = @(
  '^\.env$', '^\.env\..*', '^\.secrets.*',   # app + project secrets
  '^login data$', '^cookies$', '^web data$'  # Chrome/Edge credential + cookie stores
)
$script:SensitiveSegments = @(
  '.atlas-helper',   # this daemon's own config.json (holds HELPER_SECRET) + audit log
  '.ssh', '.aws', '.gnupg', '.azure', '.kube'  # key and cloud-credential stores
)

function Test-Sensitive([string]$full) {
  $leaf = [IO.Path]::GetFileName($full)
  foreach ($pat in $script:SensitiveLeafPatterns) {
    if ($leaf -match $pat) { return $true }
  }
  # Any path SEGMENT matching a protected directory name, so both the folder
  # and everything under it are covered (e.g. .ssh\id_rsa, not just .ssh).
  $segments = $full -split '[\\/]'
  foreach ($seg in $segments) {
    if ($script:SensitiveSegments -contains $seg.ToLowerInvariant()) { return $true }
  }
  return $false
}

# Resolve first, THEN compare. Comparing the raw string would let
# "C:\Users\me\..\..\Windows\System32" pass a prefix check and then land
# somewhere else entirely.
function Resolve-Safe([string]$path) {
  if ([string]::IsNullOrWhiteSpace($path)) { throw "empty path" }
  $p = $path -replace '^~', $env:USERPROFILE
  $p = [Environment]::ExpandEnvironmentVariables($p)
  $full = [IO.Path]::GetFullPath($p)
  if (Test-Sensitive $full) {
    throw "refused: that path is a credential or secret store the helper will not touch: $full"
  }
  foreach ($root in $AllowedRoots) {
    $r = $root.TrimEnd('\')
    if ($full -eq $r -or $full.StartsWith($r + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
      return $full
    }
  }
  throw "path is outside the folders this helper is allowed to touch: $full"
}

# ── Chrome DevTools Protocol over a WebSocket ────────────────────────────
# Reading a page needs Runtime.evaluate, and that is only reachable over the
# per-tab WebSocket - the HTTP /json endpoints can list and open tabs but
# cannot look inside one.
#
# Windows PowerShell 5.1 has no WebSocket cmdlet, so this drives
# System.Net.WebSockets.ClientWebSocket directly. Every call is awaited with an
# explicit timeout: a hung socket here would otherwise hold the daemon's single
# work loop open until the server's 90s timeout, which looks to the Owner like
# ATLAS ignoring them.
function Invoke-Devtools([string]$wsUrl, [string]$expression, [int]$timeoutMs = 20000) {
  if ([string]::IsNullOrWhiteSpace($wsUrl)) { throw "this tab exposes no debugger socket" }
  $ws = New-Object System.Net.WebSockets.ClientWebSocket
  $cts = New-Object System.Threading.CancellationTokenSource
  $cts.CancelAfter($timeoutMs)
  try {
    $ws.ConnectAsync([Uri]$wsUrl, $cts.Token).Wait($timeoutMs) | Out-Null
    if ($ws.State -ne 'Open') { throw "could not open the debugger socket (state $($ws.State))" }

    # returnByValue so the result arrives as JSON rather than a remote handle.
    $msg = @{
      id     = 1
      method = "Runtime.evaluate"
      params = @{ expression = $expression; returnByValue = $true; awaitPromise = $true }
    } | ConvertTo-Json -Depth 6 -Compress
    $bytes = [Text.Encoding]::UTF8.GetBytes($msg)
    $seg = New-Object System.ArraySegment[byte] (,$bytes)
    $ws.SendAsync($seg, 'Text', $true, $cts.Token).Wait($timeoutMs) | Out-Null

    # One logical reply can arrive in several frames; keep reading to EndOfMessage.
    $buf = New-Object byte[] 65536
    $sb = New-Object System.Text.StringBuilder
    do {
      $seg2 = New-Object System.ArraySegment[byte] (,$buf)
      $task = $ws.ReceiveAsync($seg2, $cts.Token)
      if (-not $task.Wait($timeoutMs)) { throw "the page did not answer in time" }
      $res = $task.Result
      [void]$sb.Append([Text.Encoding]::UTF8.GetString($buf, 0, $res.Count))
    } while (-not $res.EndOfMessage)

    $parsed = $sb.ToString() | ConvertFrom-Json
    if ($parsed.result.exceptionDetails) {
      throw "the page threw: $($parsed.result.exceptionDetails.text)"
    }
    $v = $parsed.result.result.value
    if ($null -eq $v) { return "" }
    if ($v -is [string]) { return $v }
    return ($v | ConvertTo-Json -Depth 8 -Compress)
  } finally {
    try { if ($ws.State -eq 'Open') { $ws.CloseAsync('NormalClosure', 'done', [Threading.CancellationToken]::None).Wait(3000) | Out-Null } } catch { }
    $ws.Dispose(); $cts.Dispose()
  }
}

# ── The work ─────────────────────────────────────────────────────────────
function Invoke-Kind([string]$kind, $a) {
  switch ($kind) {

    "fs.list" {
      $p = Resolve-Safe $a.path
      $items = Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop | ForEach-Object {
        [pscustomobject]@{
          name  = $_.Name
          path  = $_.FullName
          dir   = $_.PSIsContainer
          size  = if ($_.PSIsContainer) { 0 } else { $_.Length }
          mtime = [int64](($_.LastWriteTimeUtc - [datetime]'1970-01-01').TotalSeconds) * 1000
        }
      }
      return @{ path = $p; items = @($items) }
    }

    "fs.read" {
      $p = Resolve-Safe $a.path
      return @{ path = $p; content = Clip (Get-Content -LiteralPath $p -Raw -ErrorAction Stop) }
    }

    "fs.write" {
      $p = Resolve-Safe $a.path
      $dir = Split-Path -Parent $p
      if ($dir -and -not (Test-Path -LiteralPath $dir)) {
        New-Item -ItemType Directory -Force -Path $dir | Out-Null
      }
      $content = [string]$a.content
      # UTF-8 without BOM: a BOM corrupts the first line for most readers.
      $enc = New-Object System.Text.UTF8Encoding($false)
      if ($a.append -eq $true) {
        [IO.File]::AppendAllText($p, $content, $enc)
      } else {
        [IO.File]::WriteAllText($p, $content, $enc)
      }
      return @{ path = $p; written = $content.Length; appended = ($a.append -eq $true) }
    }

    # "shell" and "powershell" are the same engine here. The server sends
    # `shell` for a one-liner and `powershell` for a multi-line script; both
    # are PowerShell on this machine, which is the whole point of the port.
    { $_ -in @("shell", "powershell") } {
      $code = if ($a.command) { [string]$a.command } else { [string]$a.script }
      if ([string]::IsNullOrWhiteSpace($code)) { throw "empty command" }
      # Written to a temp .ps1 and run with -File, NOT passed as -Command.
      # -Command re-parses the string through the caller's quoting rules, which
      # silently strips the double quotes around paths like
      # "$HOME/Documents/Claude Projects" and turns a working command into
      # "positional parameter cannot be found". -File hands the bytes over
      # untouched. This was caught by running a real command, not by parsing it.
      $tmp = Join-Path $env:TEMP ("atlas-cmd-" + [guid]::NewGuid().ToString("N") + ".ps1")
      try {
        # UTF-8 WITH BOM: powershell.exe -File assumes the ANSI codepage
        # otherwise, and any non-ASCII character in the script is mojibake.
        # Force the child's own output encoding too, so Write-Output of a
        # non-ASCII string is emitted as UTF-8 rather than the console codepage.
        $preamble = "[Console]::OutputEncoding = [Text.Encoding]::UTF8" + [Environment]::NewLine
        [IO.File]::WriteAllText($tmp, $preamble + $code, (New-Object System.Text.UTF8Encoding($true)))
        # A child process, not Invoke-Expression: a runaway command cannot take
        # the daemon down with it, and stdout+stderr are captured together.
        $psi = New-Object Diagnostics.ProcessStartInfo
        $psi.FileName = "powershell.exe"
        $psi.Arguments = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$tmp`""
        $psi.RedirectStandardOutput = $true
        $psi.RedirectStandardError = $true
        $psi.UseShellExecute = $false
        $psi.CreateNoWindow = $true
        # UTF-8 on the PIPE as well as on disk. Without these two lines the
        # child's stdout is decoded with the console codepage and every
        # non-ASCII character is mangled on the way back - an em-dash became
        # "-" and a curly quote became "?". The -Encoding UTF8 added to
        # Get-Content fixed the READ; this fixes the step after it.
        $psi.StandardOutputEncoding = [Text.Encoding]::UTF8
        $psi.StandardErrorEncoding = [Text.Encoding]::UTF8
        $proc = [Diagnostics.Process]::Start($psi)
        $stdout = $proc.StandardOutput.ReadToEnd()
        $stderr = $proc.StandardError.ReadToEnd()
        $proc.WaitForExit(180000) | Out-Null
        $exitCode = if ($proc.HasExited) { $proc.ExitCode } else { -1 }
        if (-not $proc.HasExited) { $proc.Kill() }
        # { code, stdout, stderr } is the shape unwrapPc reads (see its a.89
        # comment). Returning { exit, text } matched none of its keys, so it
        # handed the raw JSON envelope on as the payload and every sentinel
        # parser then read "no sentinel found" as a successful empty result.
        return @{ code = $exitCode; stdout = Clip $stdout; stderr = Clip $stderr }
      } finally {
        if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue }
      }
    }

    # Chrome and Edge are driven over the DevTools Protocol. This needs the
    # browser started once with --remote-debugging-port=9222; install.ps1
    # explains it and the error below says so rather than failing vaguely.
    "browser" {
      $port = if ($cfg.devtoolsPort) { [int]$cfg.devtoolsPort } else { 9222 }
      $dt = "http://127.0.0.1:$port"
      try { $tabs = Invoke-RestMethod "$dt/json/list" -TimeoutSec 8 }
      catch {
        throw "no browser is listening on $dt. Start Chrome or Edge once with --remote-debugging-port=$port (install.ps1 explains it), then try again."
      }
      $pages = @($tabs | Where-Object { $_.type -eq "page" })
      switch ([string]$a.action) {
        "tabs" { return @{ tabs = @($pages | ForEach-Object { @{ title = $_.title; url = $_.url; id = $_.id } }) } }
        "active" {
          $t = $pages | Select-Object -First 1
          if (-not $t) { throw "no open tabs" }
          return @{ title = $t.title; url = $t.url; id = $t.id }
        }
        "open" {
          if (-not $a.url) { throw "open needs a url" }
          $r = Invoke-RestMethod "$dt/json/new?$([uri]::EscapeDataString([string]$a.url))" -Method Put -TimeoutSec 10
          return @{ opened = $a.url; id = $r.id }
        }
        "text" {
          $t = if ($a.id) { $pages | Where-Object { $_.id -eq [string]$a.id } | Select-Object -First 1 }
               else { $pages | Select-Object -First 1 }
          if (-not $t) { throw "no such tab" }
          $r = Invoke-Devtools $t.webSocketDebuggerUrl "document.body.innerText"
          return @{ title = $t.title; url = $t.url; text = Clip $r }
        }
        "js" {
          if (-not $a.js) { throw "js needs an expression" }
          $t = if ($a.id) { $pages | Where-Object { $_.id -eq [string]$a.id } | Select-Object -First 1 }
               else { $pages | Select-Object -First 1 }
          if (-not $t) { throw "no such tab" }
          $r = Invoke-Devtools $t.webSocketDebuggerUrl ([string]$a.js)
          return @{ title = $t.title; url = $t.url; result = Clip $r }
        }
        default {
          throw "browser action '$($a.action)' is not one of: tabs, active, open, text, js"
        }
      }
    }

    "screenshot" {
      Add-Type -AssemblyName System.Windows.Forms, System.Drawing
      $b = [Windows.Forms.SystemInformation]::VirtualScreen
      $bmp = New-Object Drawing.Bitmap $b.Width, $b.Height
      try {
        $g = [Drawing.Graphics]::FromImage($bmp)
        try { $g.CopyFromScreen($b.Location, [Drawing.Point]::Empty, $b.Size) } finally { $g.Dispose() }
        $ms = New-Object IO.MemoryStream
        try {
          $bmp.Save($ms, [Drawing.Imaging.ImageFormat]::Png)
          return @{ width = $b.Width; height = $b.Height; png_base64 = [Convert]::ToBase64String($ms.ToArray()) }
        } finally { $ms.Dispose() }
      } finally { $bmp.Dispose() }
    }

    "kill" {
      Set-Content -LiteralPath $KillFile -Value "set by ATLAS at $(Get-Date -Format o)" -Encoding UTF8
      return @{ stopped = $true; note = "OFF kill-file set at $KillFile. Delete it to resume." }
    }

    default { throw "unknown kind '$kind'" }
  }
}

# ── Wire ─────────────────────────────────────────────────────────────────
function Post-Helper($body) {
  return Invoke-RestMethod "$BaseUrl/api/helper" -Method Post `
    -Headers @{ Authorization = "Bearer $Secret" } `
    -ContentType "application/json" `
    -Body ($body | ConvertTo-Json -Depth 8 -Compress) `
    -TimeoutSec 60
}

Write-Audit "helper starting; server=$BaseUrl roots=$($AllowedRoots -join '; ')"
Write-Host "ATLAS helper running. Server: $BaseUrl"
Write-Host "Allowed folders: $($AllowedRoots -join '; ')"
Write-Host "Stop with Ctrl+C. Kill-file: $KillFile"

while ($true) {
  try {
    if (Test-Path -LiteralPath $KillFile) {
      if (-not $Once) { Start-Sleep -Seconds 5; continue }
      Write-Host "OFF kill-file present; taking no work."
      break
    }

    # The route answers { command: <cmd or null> } - NOT the command bare.
    # Reading $resp.id instead of $resp.command.id meant the daemon never saw
    # any work, while claimNext() had ALREADY marked the row running and fired
    # the heartbeat: the Devices panel showed green while every call timed out
    # at 90s. Caught in review, not by a test - hence helper.contract.test.ts.
    $resp = $null
    try { $resp = Post-Helper @{ op = "next" } }
    catch { Write-Audit "poll failed: $($_.Exception.Message)"; Start-Sleep -Seconds 10; if ($Once) { break } else { continue } }
    $cmd = if ($null -ne $resp -and $resp.PSObject.Properties.Name -contains 'command') { $resp.command } else { $resp }

    if (-not $cmd -or -not $cmd.id) {
      if ($Once) { Write-Host "no work queued."; break }
      Start-Sleep -Seconds $PollSeconds
      continue
    }

    $summary = ($cmd.args | ConvertTo-Json -Compress -Depth 4)
    if ($summary.Length -gt 400) { $summary = $summary.Substring(0, 400) + "..." }
    Write-Audit "RUN $($cmd.id) $($cmd.kind) $summary"

    $ok = $true; $result = $null
    try { $result = Invoke-Kind $cmd.kind $cmd.args }
    catch { $ok = $false; $result = @{ error = $_.Exception.Message } }

    Write-Audit ("DONE {0} ok={1}" -f $cmd.id, $ok)
    try { Post-Helper @{ op = "result"; id = $cmd.id; ok = $ok; result = $result } | Out-Null }
    catch { Write-Audit "result post failed for $($cmd.id): $($_.Exception.Message)" }

    if ($Once) { break }
  } catch {
    Write-Audit "loop error: $($_.Exception.Message)"
    Start-Sleep -Seconds 5
    if ($Once) { break }
  }
}
