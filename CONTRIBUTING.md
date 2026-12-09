# Contributing

Thanks for helping. HeyAutomation is alpha and Windows first; small, focused pull requests are easiest to review.

## Setup

Requirements: Node.js 24 or newer. Windows 10/11 is needed to run the service; only Windows is supported and tested for now (CI runs on Windows only); Linux and macOS contributions are welcome.

On CI (`CI=true`) the tests that spawn the real `powershell.exe` are skipped (ACL reads, the `.ps1` script tests, the orphan process-tree tests, the real-ACL bws gate, the real DPAPI `wincred` tests), because the GitHub runner's PowerShell cold start is erratic. Run `npm test` locally on Windows before opening a PR.

```
git clone https://github.com/Abrujolhos/HeyAutomation.git
cd HeyAutomation
npm ci
```

## Scripts

| Command | What it does |
|---|---|
| `npm test` | vitest (an `ExperimentalWarning: SQLite` notice is expected) |
| `npm run typecheck` | `tsc --noEmit` for the server and the UI |
| `npm run build` | `tsc` to `dist/` and Vite to `dist/ui` |
| `npm run dev` | server with automatic restart (`tsx watch`) |
| `npm run dev:server` | development server for working on the UI (temporary data) |
| `npm run heyauto -- <command>` | the CLI |
| `npm run openapi` | regenerate `docs/openapi.json` after changing API routes |

## Tests first

Use test-driven development: write the test, watch it fail for the right reason, implement, watch it pass. Bug fixes start with a test that reproduces the bug. Tests must not touch your real data: use temporary folders and the `HEYAUTO_*` variables. A rare timeout in a timing-sensitive test can happen on a slow machine; rerun before assuming a regression.

## Style

- TypeScript, strict mode, ES modules. Follow the surrounding code.
- External commands always with `shell: false` and an argument array. The service listens on `127.0.0.1` only.
- UI components use CSS variables from `ui/src/theme.css` (see `DESIGN.md`), no loose colours or fonts.
- Interface text is Portuguese (PT-PT); technical docs in `docs/` are Portuguese; root documents are English. Translations are welcome.

## Pull request checklist

- [ ] Tests added or updated, and `npm test`, `npm run typecheck` and `npm run build` pass.
- [ ] `npm run openapi` run if routes or schemas changed, and `docs/openapi.json` committed.
- [ ] Docs and `docs/CHANGELOG.md` updated when behaviour changes.
- [ ] No secrets, tokens, personal data or user automation scripts in the diff.
- [ ] Security-relevant changes (auth, ACL, process execution, secrets) explained in the description.

## Never commit secrets or data

Never commit API keys, tokens, passwords, `.env` files, the SQLite database, logs, run folders, the `automations/` folder or documents produced by automations. The `.gitignore` covers the common cases; check `git status` before every commit. If you committed a secret by accident, tell the maintainers privately (see [SECURITY.md](SECURITY.md)) and rotate it; deleting it in a later commit is not enough.

## Reporting bugs and ideas

Use the issue templates. For vulnerabilities, follow [SECURITY.md](SECURITY.md) instead of opening an issue.
