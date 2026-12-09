# HeyAutomation

[Português (PT-PT)](README.pt-PT.md)

A local automation service for Windows. It schedules and runs your own scripts in one place and gives you a queue, per-run logs, per-automation pause, a global kill switch, per-automation configuration, a web UI, a REST API and an MCP server so an AI assistant can operate it. It listens on `127.0.0.1` only.

> **Status: alpha, Windows first.** Single user, single machine. The core is built and tested, but expect rough edges and breaking changes. Not meant to be exposed to a network.

## Who it is for

You have a growing pile of scripts (Node, Python, PowerShell, anything with an executable) that run on a schedule or on demand, and you want to see what ran, what failed and why, pause one without editing a scheduler, and recover cleanly when the PC was off. HeyAutomation replaces a mix of Windows Task Scheduler entries with one service you can inspect.

## Features

- **Scheduling with catch-up.** Cron schedules with time zones, `at_boot` triggers, and one catch-up run when the service was stopped (missed slots inside the window collapse into one run; older ones are recorded as `missed`).
- **Queue and concurrency.** Global concurrency limit, one run per automation at a time, `overlap` policy, named `locks`, retries with jitter, and a `since` window handed to the script.
- **Kill switch and pause.** Cancel everything and block new runs with one action. Pause a single automation, optionally until a date. A circuit breaker pauses an automation after three consecutive failures.
- **Logs and events.** UTF-8 log per run (live in the UI), exit code, failure reason, and structured `::heyauto::{json}` events for progress, summaries and output files.
- **REST API.** Scoped Bearer tokens (`read`, `run`, `config`, `admin`) and an OpenAPI 3.1 document (`docs/openapi.json`).
- **MCP server.** `POST /mcp` exposes the same operations to an MCP client, filtered by token scope, with a `confirm` flag on destructive tools.
- **Web UI.** Dashboard, automations, runs with live log, queue, secrets, settings (tokens) and audit trail. Light and dark themes, usable at mobile widths. The interface text is in Portuguese (PT-PT).
- **Secrets.** Automations reference secrets by name; values are stored encrypted with Windows DPAPI (`wincred`), or optionally fetched from Bitwarden Secrets Manager (`bws`, installed by you). Values never reach the database, API or UI, and are masked in logs.
- **Draft mode.** Automations that send things outside (`sends_external`) run in `draft` mode by default and must honour `HEYAUTO_MODE=draft`. An approval workflow is planned (see `docs/ROADMAP.md`).
- **Per-automation configuration.** A JSON Schema in the manifest generates a form in the UI, with versions, history and conflict detection.

## Architecture

```
 Web UI (React) ──┐
 REST API (Hono) ─┼──> services ──> engine + scheduler ──> runner ──> child process (your script)
 MCP (POST /mcp) ─┘                     │
 CLI (heyauto) ─────────────────────────┴──> SQLite (node:sqlite)

 One Node.js process, listening on 127.0.0.1 only.
```

More in `docs/ARCHITECTURE.md` (Portuguese).

## Requirements

- Windows 10 or 11.
- Node.js 24 or newer (uses the experimental `node:sqlite` module; an `ExperimentalWarning: SQLite` message is expected).
- PowerShell (included with Windows) for the start scripts.

**Supported platform: Windows 10/11 only, for now.** Linux and macOS are not supported yet (process-tree handling, ACL checks and DPAPI secrets are Windows-specific); contributions are welcome. CI runs on Windows only.

## Quick start

```
git clone https://github.com/Abrujolhos/HeyAutomation.git
cd HeyAutomation
npm ci
npm run build
npm run heyauto -- workspace init     # seeds the automations folder with two examples
npm run heyauto -- init               # creates the local user (hidden password prompt)
npm start                             # starts the service
```

Open <http://127.0.0.1:4747/> and log in with the user you created. Then create your first automation:

```
npm run heyauto -- new my-first-automation
npm run heyauto -- validate my-first-automation
```

Write the script, fill in the folder's `README.md`, and run it once from the UI in draft mode. By default everything lives in `%USERPROFILE%\HeyAutomation` (`data`, `automations`, `documents`); set `HEYAUTO_HOME` to move it. See [INSTALL.md](INSTALL.md) and [USAGE.md](USAGE.md).

## Security in short

- Listens on `127.0.0.1` only and checks the `Host` and `Origin` headers; no CORS.
- Local password (scrypt), sessions, and scoped, revocable API tokens. Everything except `GET /api/health` and `POST /api/login` requires authentication.
- The service refuses to start if other Windows principals can write to its folders (ACL gate); `scripts\harden-acl.ps1` prints the fix.
- Commands run with `shell: false` and argument arrays; shells and `.bat` files are rejected in manifests.
- Secrets are encrypted with DPAPI and masked in logs, API, MCP and UI.

Details in [SECURITY.md](SECURITY.md) and `docs/SECURITY.md` (Portuguese). Report vulnerabilities privately; see [SECURITY.md](SECURITY.md).

## Your automation scripts are never part of this repository

The `automations/` folder (your scripts and manifests), `data/` (database, logs, run folders, backups) and `documents/` live outside the application code and are git-ignored here. `heyauto workspace init` makes the automations folder a local git repository with no remote, and the service takes a daily backup. Keep your scripts private unless you decide otherwise.

## Where your data lives

By default the workspace root is `%USERPROFILE%\HeyAutomation` (or the folder in `HEYAUTO_HOME`). Inside it, `data`, `automations`, `documents`, `private` and `secrets` are never part of this repository. On startup and on `heyauto init`, a guard creates `private/`, writes a `*` `.gitignore` at the workspace root (only if none exists) and warns if the root sits inside a git work tree.

## Documentation

Root documents are in English. The technical documents in `docs/` are in Portuguese (PT-PT); translations are welcome. Start at `docs/INDEX.md`.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md).

## License

[MIT](LICENSE)
