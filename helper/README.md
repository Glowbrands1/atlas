# A.T.L.A.S. Helper — Windows

This is what gives ATLAS hands on your PC. Without it, the `pc_*` tools all
answer "the helper is not connected" — which is the correct, safe default.

The project was originally built against a **macOS** daemon that was never part
of this repo. This is the Windows replacement, written for s03.

## Install

```powershell
cd helper
.\install.ps1 -BaseUrl https://your-atlas.vercel.app -Secret <HELPER_SECRET>
```

`HELPER_SECRET` must be set in Vercel, and the same value passed to `install.ps1`.
Both sides must match or the server
refuses the connection.

If PowerShell blocks the script, that's the execution policy, not a bug:

```powershell
Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
```

That affects your account only and needs no admin rights.

The installer registers a Scheduled Task that starts the helper at logon and
restarts it if it dies. It runs **as you** — deliberately. The helper should
have exactly your permissions and not one more.

## Check it worked

Ask ATLAS *"is my PC connected?"* (she calls `pc_status`), or read
`%USERPROFILE%\.atlas-helper\audit.log`.

For a single test poll without installing anything:

```powershell
.\atlas-helper.ps1 -Once -Verbose
```

## How it works

Nothing listens on a port here. The daemon makes **outbound HTTPS only**:

```
  daemon  --POST /api/helper {op:"next"}-->  server     (any work for me?)
  daemon  <--{id, kind, args}-------------  server
  daemon  [runs it locally as you]
  daemon  --POST /api/helper {op:"result"}-> server
```

So there is no inbound attack surface, and it works behind any router or
corporate firewall that allows normal web traffic.

## What it can do

| kind | what happens |
|---|---|
| `fs.list` / `fs.read` / `fs.write` | files, inside the allowed folders only |
| `shell` / `powershell` | PowerShell, in a child process, output captured |
| `screenshot` | full virtual desktop, returned as PNG |
| `browser` | Chrome/Edge — list tabs, active tab, open a URL, **read the page text, run JavaScript** *(see below)* |
| `kill` | sets the OFF file and stops taking work |

## Four things that stop it

1. **The OFF kill-file.** Ask ATLAS to stop and she creates
   `%USERPROFILE%\.atlas-helper\OFF`. While it exists the daemon takes no work
   at all. Delete the file to resume — or create it yourself:
   ```powershell
   New-Item "$env:USERPROFILE\.atlas-helper\OFF" -ItemType File
   ```
2. **The folder allow-list.** File operations are confined to `allowedRoots` in
   `config.json` — your home folder by default, which excludes `C:\Windows`,
   `Program Files` and every other user's profile. The check runs on the
   **resolved** path, so `..\..\Windows\System32` cannot sneak out.
3. **The server's refusal list.** A short list of no-undo commands (deleting a
   drive root, formatting a disk, disabling Defender, wiping shadow copies,
   privilege escalation) is refused *before it is ever queued*. See
   `src/lib/toolguard.ts`. Treat it as a second pair of eyes, not the only one.
4. **The audit log.** Every command is written to
   `%USERPROFILE%\.atlas-helper\audit.log` before it runs.

## Browser control needs one extra step

Reading a page needs Chrome or Edge started once with remote debugging:

```powershell
chrome.exe --remote-debugging-port=9222
```

Without it, `pc_browser` reports exactly that and everything else still works.

All five actions are implemented: `tabs`, `active`, `open`, `text` (the visible
text of the page) and `js` (any expression, evaluated in the page). `text` and
`js` go over the DevTools WebSocket — Windows PowerShell 5.1 has no WebSocket
cmdlet, so the helper drives `ClientWebSocket` directly, with an explicit
timeout on every call so a hung page cannot block the work loop. A JavaScript
exception is reported back as an error rather than swallowed.

## Uninstall

```powershell
.\install.ps1 -Uninstall
```

Removes the scheduled task. Your config and audit log stay in
`%USERPROFILE%\.atlas-helper` until you delete that folder.

## A word about trust

This daemon runs whatever the server sends it, as you, with no per-command
confirmation — that was a deliberate choice ("free rein"). The protections
above are hygiene, not a sandbox. If that trade ever stops feeling right, the
OFF file is one command away and uninstalling is one more.
