# AGENTS.md

Local automation service for Windows (Node 24, TypeScript). Status: alpha. Read `README.md` first, then `docs/INDEX.md`.

## Commands

- `npm test`: vitest (the "ExperimentalWarning: SQLite" notice is expected).
- `npm run typecheck`: server and UI.
- `npm run build`: `tsc` to `dist/` and Vite to `dist/ui`.
- `npm run dev`: `tsx watch src/index.ts`.
- `npm run heyauto`: CLI (`tsx src/cli.ts`).
- `npm run openapi`: regenerate `docs/openapi.json`.

## Rules

- External commands always with `shell: false` and an argument array.
- Listen on `127.0.0.1` only.
- Never edit a user's automation scripts. Automations live in `HEYAUTO_AUTOMATIONS_DIR`, which is NOT part of this repository. Data lives in `HEYAUTO_DATA_DIR`.
- Tests first: write the test, watch it fail, then implement.
- No secrets in the repository (`.env` is git-ignored); never commit user data.
- Work on branches and pull requests.

## Where to read

- Vocabulary: `GLOSSARY.md`. Index: `docs/INDEX.md`. Decisions: `docs/adr/`.
