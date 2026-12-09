# Install and start

A local Windows service. It listens on `127.0.0.1` only. There is no multi-machine or server installation.

## Requirements

- Windows 10 or 11. This is the only supported platform for now; Linux and macOS are not supported yet (contributions welcome).
- Node.js 24 or newer (it uses the experimental `node:sqlite` module; the `ExperimentalWarning: SQLite` message is expected).
- PowerShell (included with Windows) for the start scripts.

## Folders

All folders default to subfolders of one root: `HEYAUTO_HOME`, or `%USERPROFILE%\HeyAutomation` when it is not set.

| Folder | Contents | Variable |
|---|---|---|
| `<root>\data` | `db.sqlite`, `logs\`, `runs\`, `backups\`, `service.lock` | `HEYAUTO_DATA_DIR` |
| `<root>\automations` | one folder per automation (outside this repository, never committed) | `HEYAUTO_AUTOMATIONS_DIR` |
| `<root>\documents` | documents produced or received by automations, `<automation id>\` | `HEYAUTO_DOCUMENTS_DIR` |

The application itself can live anywhere (for example the folder you cloned it into).

### Where your data lives

The default root is `%USERPROFILE%\HeyAutomation`, or `HEYAUTO_HOME` when set. `data`, `automations`, `documents`, `private` and `secrets` under it are never part of the repository. The workspace guard (run at service start and by `heyauto init`) creates `<root>\private`, writes a `.gitignore` containing `*` at the root if none exists (an existing one is never overwritten) and warns if the root is inside a git work tree.

## Environment variables

All optional. The service does not read a `.env` file: set them in the environment of the process (or your user environment). `.env.example` lists the main ones.

| Variable | Default | Notes |
|---|---|---|
| `HEYAUTO_HOME` | `%USERPROFILE%\HeyAutomation` | root of the three folders below |
| `HEYAUTO_PORT` | `4747` | 1 to 65535 |
| `HEYAUTO_DATA_DIR` | `<root>\data` | |
| `HEYAUTO_AUTOMATIONS_DIR` | `<root>\automations` | |
| `HEYAUTO_DOCUMENTS_DIR` | `<root>\documents` | |
| `HEYAUTO_SESSION_HOURS` | `12` | how long a UI login lasts, 1 to 8760 hours (use e.g. `720` to stay signed in on your own PC; the cookie is HttpOnly, SameSite=Strict, localhost only) |
| `HEYAUTO_TZ` | `Europe/Lisbon` | IANA time zone for schedules without their own `tz` |
| `HEYAUTO_GLOBAL_CONCURRENCY` | `2` | simultaneous runs (always 1 per automation) |
| `HEYAUTO_LOG_RETENTION_DAYS` | `30` | older logs and run folders are deleted |

Invalid values make the service refuse to start with the error message. Automation secrets never go into these folders or the repository.

## First install

```
git clone https://github.com/Abrujolhos/HeyAutomation.git
cd HeyAutomation
npm ci
npm run build
npm run heyauto -- workspace init      # seeds the automations folder (never overwrites; local git, no remote)
npm run heyauto -- init                # creates the user (password of 12 to 256 characters, hidden prompt)
npm run heyauto -- validate            # checks the manifests
```

`init` prints the recommended `icacls` command that restricts the root folder to your user. It does not run it for you: run it yourself in an elevated console if you want (see `docs/SECURITY.md`). The service refuses to start while other principals can write to its folders; `scripts\harden-acl.ps1` prints (and with `-Apply` runs) the fix.

## Start and stop

- By hand, with a window: `npm start` (same as `node dist\index.js`).
- Without a window: `powershell -File scripts\start.ps1 -NodeExe <absolute path to node.exe>`. It runs `node dist\index.js` hidden and keeps anything node prints before the logger is up in `data\logs\service-console.log` and `service-console.err.log`.
- Stop: `powershell -File scripts\stop.ps1` (stops the node whose pid is in `data\service.lock`, after confirming it is `dist\index.js` and owns the port), or Ctrl+C in the window. On SIGINT/SIGTERM the service cancels running executions (waits up to 8 s) and releases the lock.
- The service log is `data\logs\service.log` (rotated at 5 MB).
- Open `http://127.0.0.1:4747/` and log in with the user created by `init`. `scripts\open.ps1` opens the browser only if the process listening on the port is the service's own.

Only one instance per data folder can run. A second one refuses to start and says which pid holds `service.lock`.

## Start at logon (optional, not done for you)

`scripts\install-logon-task.ps1` registers the Windows scheduled task `HeyAutomation` (at logon, hidden, running `start.ps1` with an absolute `node.exe`) and exports its XML to `<root>\cronjobs\HeyAutomation.xml`. `scripts\uninstall-logon-task.ps1` removes it. With `-PrintOnly` the first one only prints what it would do.

## Connect an MCP client (optional, not done for you)

`npm run heyauto -- mcp-config` prints a `claude mcp add ...` command with a placeholder token. It changes no configuration. See `USAGE.md`.

## Development

```
npm test               # vitest
npm run typecheck      # server and UI
npm run build          # tsc to dist\ + vite to dist\ui
npm run dev            # server with automatic restart (tsx watch)
npm run dev:server     # development server for the UI
npm run openapi        # regenerates docs\openapi.json
```

Update: `git pull`, `npm ci`, `npm run build`, restart the service. Database migrations run on their own at startup.
