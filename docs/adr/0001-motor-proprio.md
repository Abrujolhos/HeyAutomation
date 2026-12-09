# ADR 0001: motor e painel próprios

> Documentação técnica em português (PT-PT); traduções bem-vindas.

Data: 2026-11-30 (spec), confirmado 2026-12-08. Estado: aceite.

## Contexto

Há muitos scripts soltos e queremos um só sítio para ver o que corre, o que falhou, pausar, mudar a configuração e dar o controlo ao Claude, no Windows, com recuperação quando o PC esteve desligado.

## Alternativas

- **Dagu como motor**, com camada nossa por cima: duas UIs, sem arranque ao ligar o PC, sem configuração persistente por automação, sem modo rascunho, licença GPL-3.0.
- **Windmill**: servidor em Docker/Linux com Postgres, worker Windows pago e sem UI, sem catch-up nem kill switch único, licença AGPL.
- **Motor e painel próprios** (escolhida).

## Decisão

Serviço Node/TypeScript próprio, SQLite local, REST, MCP e UI no mesmo processo. Ideias reaproveitadas dos dois (catch-up com janela, política de sobreposição, pausa com motivo, retry com jitter, formulário gerado do schema) foram reimplementadas; nenhum código foi copiado.

## Consequências

- Faz exatamente o que era preciso e cabe numa máquina Windows sem Docker.
- Somos donos de toda a manutenção, incluindo a segurança de uma API local que executa comandos.
- `node:sqlite` é experimental: só `src/db/db.ts` o toca, para poder trocar por `better-sqlite3`.
- As funcionalidades do Plano B ficam por construir (ver `docs/FEATURES.md`).

