# Arquitetura

> Documentação técnica em português (PT-PT); traduções bem-vindas.

Um único processo Node 24 (TypeScript) que faz de motor, agendador, API REST, servidor MCP e servidor da UI. Só escuta em `127.0.0.1`.

## Camadas

```
UI (React, dist/ui) ─┐
API REST (Hono) ─────┼─> services/*  ─> engine + scheduler ─> runner ─> processo-filho (script)
MCP (POST /mcp) ─────┘                         │
CLI (heyauto) ─────────────────────────────────┴─> SQLite (node:sqlite)
```

| Ficheiro | Responsabilidade |
|---|---|
| `src/config.ts` | `AppConfig` a partir de `HEYAUTO_*` |
| `src/db/db.ts`, `migrations.ts` | única porta para o SQLite; migrações por `PRAGMA user_version` (hoje a v1) |
| `src/manifest/*` | validação estrita do `automation.yaml` (zod, ajv para `config_schema`) e leitura da pasta |
| `src/runner/process.ts`, `events.ts` | arrancar o processo (`shell: false`), limitar a saída, matar a árvore (`taskkill /PID /T /F`), ler eventos `::heyauto::`, mascarar valores de segredos |
| `src/secrets/*` | `refs` (nomes e referências), `wincred` (cofre DPAPI), `bws` (Bitwarden, opcional), `resolver` (cache 60 s, falha fechada), `mask` (substituição em fluxo) |
| `src/engine/engine.ts` | fila, concorrência, `locks`, `overlap`, retry, disjuntor, pausa, kill switch, recuperação de órfãs |
| `src/scheduler/*` | cron com fuso (croner), catch-up, `at_boot`, janela `since` |
| `src/services/*` | vistas e comandos usados por API, MCP e UI (uma só lógica); `secrets` lista nomes e estado, define e apaga |
| `src/api/*` | Hono + zod-openapi, autenticação, rotas, serve a UI |
| `src/mcp/server.ts` | ferramentas MCP filtradas por âmbito |
| `src/cli/*`, `src/cli.ts` | `init`, `token`, `new`, `validate`, `workspace init`, `secret`, `mcp-config` |
| `src/maintenance.ts`, `src/singleton.ts`, `src/index.ts` | cópias, retenção, instância única, arranque |
| `ui/` | React 19 + Vite; modo "Operate" (ver `DESIGN.md`) |

## Arranque (`src/index.ts`)

1. Carrega a configuração e abre o registo (`data\logs\service.log`).
2. `acquireSingleton`: ficheiro `service.lock` com pid e instante de arranque da máquina; recusa se outro processo vivo o tem; assume o lock de um pid morto.
3. Abre a base de dados e migra. Carrega os manifestos (recarregados a cada tick; se a leitura falhar mantém a lista anterior).
4. `engine.recoverOrphans()`: execuções `running` de um serviço que morreu passam a `lost`.
5. `scheduler.onBoot`: catch-up dentro da janela e `at_boot` (uma vez por dia local).
6. Temporizadores: `pump` do motor a cada 1 s (arranca o que cabe na concorrência), `tick` do agendador a cada 15 s, manutenção a cada hora (e no arranque).
7. Começa a escutar em `127.0.0.1:<porta>`. Erro do servidor HTTP (por exemplo porta ocupada) termina o serviço e liberta o lock.

Paragem (SIGINT, SIGTERM, SIGBREAK): para os temporizadores, cancela as execuções em curso (até 8 s), fecha HTTP e base de dados, liberta o lock.

## Fluxo de uma execução

1. Algo pede uma execução (`schedule`, `catchup`, `at_boot`, `manual`, `retry`) através de `engine.enqueue`. Kill switch ligado, pausa e `overlap: skip` com execução ativa produzem uma execução `skipped` com o motivo (nunca falha silenciosa).
2. A execução fica `queued` na tabela `runs` (com `scheduled_for`, `since`, `mode`).
3. O `pump` escolhe as execuções elegíveis respeitando a concorrência global e por automação (1) e os `locks`.
3b. Se o manifesto tem `secrets`, a execução passa a `running` (ocupa a vaga) e o motor resolve todos os segredos antes de arrancar; se algum falhar, termina `failed` com `secret_unavailable:<ENV_NAME>` sem arrancar nada. Cancelar durante a resolução cancela sem arrancar. A cache (60 s, só memória) liberta-se no fim da execução.
4. O runner arranca o comando com o contrato de ambiente (`HEYAUTO_RUN_ID`, `HEYAUTO_AUTOMATION_ID`, `HEYAUTO_PARAMS_FILE`, `HEYAUTO_CONFIG_FILE`, `HEYAUTO_SINCE`, `HEYAUTO_MODE`, `HEYAUTO_OUT_DIR`, `HEYAUTO_DOCS_DIR`, `PYTHONUTF8=1`, `PYTHONIOENCODING=utf-8`), escreve o log em UTF-8 limitado e extrai os eventos.
5. No fim: `succeeded` (código 0), `failed`, `cancelled` ou timeout. Falha: contador de falhas seguidas; à 3.ª a automação fica em pausa (`circuit_breaker`); senão, se o manifesto tem `retry`, agenda uma execução `retry`.

O modo de uma execução é `live` só se a automação não envia para fora, ou se `mode: auto` com `auto_confirmed`. Caso contrário é `draft` (o script não deve enviar nada).

## Dados (SQLite, `data\db.sqlite`)

| Tabela | Conteúdo |
|---|---|
| `runs` | uma linha por execução: automação, origem, estado, tentativa, `scheduled_for`, `not_before`, tempos, código de saída, erro, `since`, modo, caminho do log |
| `run_events` | eventos `progress`, `output`, `summary`, etc. de cada execução |
| `automation_state` | pausa (`paused`, `paused_until`, `pause_reason`), falhas seguidas, último sucesso |
| `config_values`, `config_history` | configuração por automação, com versão e histórico |
| `audit_log` | quem fez o quê e quando |
| `settings` | pares chave-valor (`last_tick_at`, `at_boot_last:<id>`, kill switch) |
| `users`, `sessions`, `tokens` | utilizador local (hash scrypt), sessões (só o sha256 do id) e tokens de API (só o sha256) |

Os segredos **não** estão na base de dados: ficam em `<dataDir>\secrets\*.bin` (DPAPI) e, opcionalmente, no Bitwarden. A tabela `settings` só tem `secrets.bws_path` e `secrets.bws_token_ref` (caminho e nome, nunca valores).

Ficheiros: `logs\<runId>.log`, `runs\<runId>\{params.json,config.json,out\}`, `backups\db-AAAAMMDD.sqlite`, `backups\automations-AAAAMMDD\`, `service.lock`.

## Agendamento

- O `tick` olha para o intervalo (último tick, agora]. Um horário pontual (menos de 2 minutos de atraso) tem origem `schedule`.
- Vários horários perdidos dentro de `catchup_window_hours` colapsam numa única execução `catchup`. Os perdidos fora da janela viram uma execução `missed` (com a contagem no motivo).
- O último tick é guardado em `settings.last_tick_at` a cada tick: é daí que o catch-up sabe desde quando o serviço esteve parado.
- Mudança de hora (Europe/Lisbon): o cron corre no fuso pedido; um horário às 01:30 corre uma vez por dia (teste em `tests/scheduler.test.ts`).
- Pausa e kill switch bloqueiam o agendamento: nem se agenda nem se regista.

## Ligações externas

Nenhuma, para além dos scripts que o utilizador põe nas automações. O serviço não faz chamadas de rede de saída.
