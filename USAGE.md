# Usage

## Concepts

- **Automation**: a folder `<automations dir>\<id>` containing `automation.yaml` and the script.
- **Run**: one execution, with its own status, log and events. Statuses: `queued`, `running`, `succeeded`, `failed`, `cancelled`, `skipped`, `missed`, `lost` (`waiting_approval` exists in the model but is not used yet: approvals are planned).
- **Run origin**: `manual`, `schedule`, `catchup`, `at_boot`, `retry`.

## Create an automation

```
npm run heyauto -- new weekly-report [--sends-external]
npm run heyauto -- validate weekly-report
```

Write the script, fill in the folder's `README.md`, validate, and run it once by hand in draft mode. The rules are in `<automations dir>\RULES.md` (seed copy in `templates\automations\RULES.md`, currently in Portuguese). Essentials: `command` plus an `args` list (never a shell, never `.bat`), no secrets, idempotent, non-zero exit code on failure, and a summary and results emitted as `::heyauto::{json}` events.

Manifest triggers: `manual`, `schedule` (`cron` and `tz`) and `at_boot` (once per local day, when the service starts). Other useful fields: `timeout_sec`, `retry` (`limit`, `interval_sec`, `jitter`), `overlap` (`skip` or `queue`), `locks`, `since.max_window_hours`, `catchup_window_hours` (24 by default), `config_schema` and `config_defaults`.

## The interface

At `http://127.0.0.1:4747/` (the interface text is in Portuguese, PT-PT):

- **Dashboard**: runs in the last 24 h, success rate, queue, running, late, upcoming runs and the kill switch. Refreshes every 5 seconds.
- **Automations**: list and detail of each one (schedule, next run, mode, 7-day success, pause, configuration, history). Run now, pause and resume from here.
- **Queue**: waiting runs, with position and reason for waiting (concurrency, lock, scheduled retry).
- **Run**: failure reason, timings, log (live while running), outputs and events. You can cancel it.
- **Secrets**: names and state of the local vault secrets (never the values); set, change and delete.
- **Settings**: effective service values (read-only) and API token management (the secret is shown once).
- **Audit**: who did what (`ui`, `token:<name>`, `claude:<name>`, `cli`, `scheduler`, `system`).

## What the service does on its own

- **Schedules**: the service checks every 15 seconds. A run triggered on time has origin `schedule`.
- **Catch-up**: if the service was stopped and missed schedules inside `catchup_window_hours`, it runs **one** `catchup` execution (several missed slots collapse into one). Missed slots outside the window are recorded as `missed`.
- **`since` window**: the script receives the instant of the last success in `HEYAUTO_SINCE` (capped by `since.max_window_hours`).
- **Circuit breaker**: on the 3rd consecutive failure the automation is paused with reason `circuit_breaker`. Resume it by hand after fixing the problem.
- **Orphan run**: if the service died mid-run, the run becomes `lost` at the next start and is not repeated.
- **Backups and cleanup**: a daily copy of the database and automations goes to `data\backups` (the 14 most recent are kept); logs and run folders older than `HEYAUTO_LOG_RETENTION_DAYS` are deleted.

## Pause, kill switch, cancel

- **Pause** (per automation, optional date): nothing is scheduled or recorded while paused. "Run now" on a paused automation ends `skipped` unless forced (needs the `config` scope).
- **Kill switch** (global): cancels everything queued and running (child processes are killed too) and blocks new runs, scheduled or manual, until released. Engaging needs a reason. Releasing needs the `admin` scope.
- **Cancel** a run: button on the run page.

## Per-automation configuration

If the manifest declares `config_schema`, the automation page shows a form generated from the schema. The stored value is versioned: if someone changed it meanwhile, saving fails with a conflict and you must reload. The script reads the values from the file named by `HEYAUTO_CONFIG_FILE`.

## Secrets for automations

A script that needs an API key does not read it from a file or receive it in arguments: the manifest only says *where* it is and the service puts the value into the process environment.

1. Store the secret (the value is read from stdin or a hidden prompt, never from an argument):

```
npm run heyauto -- secret set openai-key              # hidden prompt
"value" | npm run heyauto -- secret set openai-key    # or via stdin (multi-line accepted)
npm run heyauto -- secret list                        # names and state only
npm run heyauto -- secret check <automation-id>       # tells which manifest references resolve
npm run heyauto -- secret rm openai-key
```

The **Secrets** page in the UI does the same.

2. Declare it in `automation.yaml`:

```yaml
secrets:
  OPENAI_API_KEY: "wincred:openai-key"
```

3. The script reads `OPENAI_API_KEY` from the environment (`process.env`, `os.environ`). The variable name cannot start with `HEYAUTO_` or repeat a key from `env`.

If a secret does not exist or cannot be read, the run fails with `secret_unavailable:OPENAI_API_KEY` and the script does not start. If the script prints the value by mistake, the log shows `***` (values of 6 or more characters), but do not rely on it: never print secrets. Values are encrypted with DPAPI for your Windows user in `<data dir>\secrets` and are **not** part of the daily backups: if you change PC or user, set them again.

### Bitwarden Secrets Manager (optional)

To fetch the secret from Bitwarden instead of storing it locally: `secrets: { K: "bws:<secret-uuid>" }`. Install `bws` yourself (see <https://bitwarden.com/help/secrets-manager-cli/>); HeyAutomation **does not include or redistribute it**. Then:

```
"<bws access token>" | npm run heyauto -- secret set bws-token
npm run heyauto -- secret config --bws-path "C:\path\to\bws.exe"
```

Always configure the **absolute path** of a `bws` installed in a folder that other users cannot modify (`PATH` is never searched). Before every launch the binary and its folder must pass the ACL gate, otherwise it fails closed with `bws: executable path not safe`.

The access token stays in the local vault (name `bws-token`, or another set with `--bws-token-ref`) and is only passed to the `bws` process. Limits: 10 s per secret; the service always runs `bws secret get <uuid> --output json`, never `bws run`.

## Tokens and the API

```
npm run heyauto -- token create <name> --scopes read,run
npm run heyauto -- token list
npm run heyauto -- token revoke <id>
```

Scopes: `read`, `run`, `config`, `approve` (reserved, no effect today), `admin` (includes all). Details in `docs/API.md` (Portuguese) and `docs/openapi.json`.

## Use from an AI assistant (MCP), optional

The MCP server is at `POST http://127.0.0.1:4747/mcp` (Bearer). To connect it to an MCP client such as Claude Code, run `npm run heyauto -- mcp-config`, which only prints the command and warnings. Recommendation: a token with `read,run`, never `admin`, and keep `cancel_run`, `engage_kill_switch`, `release_kill_switch` and `set_config` on "ask".
