# Stack

> Documentação técnica em português (PT-PT); traduções bem-vindas.

Escolhida em 2026-12 para um serviço local, só Windows, com um utilizador. Dependências diretas em `package.json`.

| Peça | Versão | Porquê |
|---|---|---|
| Node.js | 24 | `node:sqlite` incluído (sem módulo nativo para compilar no Windows), `fetch` e Web Streams nativos |
| TypeScript | 7 | modo estrito |
| `node:sqlite` | do Node | uma só dependência de base de dados, ficheiro local. Experimental: se uma versão futura mudar, só `src/db/db.ts` troca (por `better-sqlite3`) |
| Hono + `@hono/node-server` | 5 / 2 | servidor HTTP pequeno, middleware claro, Web Standards (partilha o `Request`/`Response` com o transporte MCP) |
| `@hono/zod-openapi` + `zod` | 1.6 / 4 | validação e `openapi.json` gerados das mesmas definições |
| `@modelcontextprotocol/sdk` | 1.32 | servidor MCP oficial, transporte HTTP "streamable" sem sessões |
| `croner` | 11 | cron com fuso IANA e cálculo de execuções anteriores (catch-up) |
| `yaml` | 2 | manifestos `automation.yaml` |
| `ajv` + `ajv-formats` | 8 / 3 | validar `config_schema` e os valores de configuração |
| React + Vite | 19 / 8 | UI (SPA servida pelo próprio serviço) |
| vitest | 5 | testes |
| tsx | 4 | `npm run dev` e o CLI |

Fontes da UI (incluídas, licença OFL): Instrument Sans e IBM Plex Sans Condensed. Cores e tipografia: ver `DESIGN.md`.

Nenhum código foi copiado do Dagu (GPL-3.0) nem do Windmill (AGPL). Ver `docs/adr/0001-motor-proprio.md`.
