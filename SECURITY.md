# Security policy

## Supported versions

HeyAutomation is alpha software. Only the latest commit on the default branch (and the latest tagged release, once there is one) receives security fixes.

## Reporting a vulnerability

Please do **not** open a public issue for a security problem.

Use GitHub's **Private Vulnerability Reporting**: on the repository page open the **Security** tab and choose **Report a vulnerability**. Include what you found, how to reproduce it, the version or commit, and the impact you expect. Never include real secrets or personal data in a report.

You can expect an acknowledgement within a few days. This is a volunteer project, so fixes are best effort; we will keep you informed and credit you in the fix if you wish.

## Threat model in short

HeyAutomation runs local commands on your PC and exposes an API, so it assumes a hostile web page or local program may try to reach it, but not an attacker who already controls your Windows account.

- **Loopback only.** The service listens on `127.0.0.1`; the `Host` header must be `127.0.0.1` or `localhost`, `Origin` must match for state-changing cookie requests, cookies are `SameSite=Strict`, and there is no CORS. The MCP endpoint accepts Bearer tokens only.
- **Authentication by default.** Only `GET /api/health` and `POST /api/login` are open. Passwords use scrypt; sessions and API tokens are stored as hashes; tokens are scoped (`read`, `run`, `config`, `approve`, `admin`) and revocable; login attempts are rate limited.
- **Hostile manifests and scripts.** Commands run with `shell: false` and argument arrays, shells and `.bat`/`.cmd` are rejected, the working directory must stay inside the automation folder (unless `external: true`), `HEYAUTO_*` variables are reserved, output is size-limited and the whole process tree is killed on cancel or timeout.
- **Folder ACL gate.** The service refuses to start if other principals can write to its folders (a writable folder means code execution as you). `scripts\harden-acl.ps1` prints the fix.
- **Secrets.** Encrypted with Windows DPAPI (current user), resolved only at run start, passed only to the child process environment, masked in logs, events and errors, and never returned by the API, MCP or UI.
- **Prompt injection.** The MCP server marks logs, events and descriptions as untrusted data and requires `confirm: true` on destructive tools.

Out of scope: someone who already controls your Windows account can read the database, edit scripts and decrypt your secrets.

The full model, known limitations and the hardening history are in [docs/SECURITY.md](docs/SECURITY.md) (Portuguese).
