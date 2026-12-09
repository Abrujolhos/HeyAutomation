# Funcionalidades

> Documentação técnica em português (PT-PT); traduções bem-vindas.

Só está em "Implementado" o que existe no código e foi testado. "Planeado, Plano B" não existe.

## Implementado

| Área | O que há | Prova |
|---|---|---|
| Automações | pasta com `automation.yaml` validado de forma estrita; `new`, `validate`, `workspace init`; exemplos `hello-heartbeat` e `failure-demo` | `tests/manifest.test.ts`, `examples.test.ts`, `cli-workspace.test.ts` |
| Execução | processo-filho sem shell, contrato `HEYAUTO_*`, log UTF-8 limitado, eventos `::heyauto::`, timeout, árvore de processos terminada | `tests/process.test.ts` |
| Motor | fila, concorrência global 2 e por automação 1, `overlap`, `locks`, retry com jitter, janela `since`, modo `draft`/`live` | `tests/engine.test.ts` |
| Horários | cron com fuso, `at_boot`, catch-up numa única execução, `missed` fora da janela, mudança de hora | `tests/scheduler.test.ts` |
| Falhas | motivo e log visíveis, disjuntor à 3.ª falha, execução órfã vira `lost` | — |
| Controlo | pausa por automação (com data), kill switch geral, cancelar execução | — |
| Configuração | `config_schema` (JSON Schema), formulário na UI, versões e histórico, conflito 409 | `tests/services.test.ts`, `schemaform.test.ts` |
| API REST | rotas, âmbitos, OpenAPI 3.1 gerado, Host/Origin, limites | `tests/api.test.ts` |
| MCP | 17 ferramentas filtradas por âmbito, `confirm` nas destrutivas | `tests/mcp.test.ts` |
| UI | login, dashboard, automações, detalhe, execução com log em direto, fila, definições (tokens), auditoria, kill switch; claro e escuro, móvel | `tests/ui.test.ts` |
| Contas | utilizador local (scrypt), sessões, tokens com âmbito, auditoria | `tests/api.test.ts`, `cli-auth.test.ts` |
| Serviço | instância única, cópias diárias (BD e automações), retenção de logs e execuções, arranque sem janela (`start.ps1`) | `tests/singleton.test.ts`, `maintenance.test.ts` |
| CLI | `init`, `token create/list/revoke`, `new`, `validate`, `workspace init`, `secret set/list/rm/check/config`, `mcp-config` | `tests/cli-*.test.ts` |
| Segredos | `secrets:` no manifesto (`wincred:nome` ou `bws:<uuid>`), cofre DPAPI, Bitwarden opcional, falha fechada, cache 60 s, mascaramento `***`, API/MCP/UI só com nomes, auditoria sem valores | `tests/secrets-*.test.ts`, `engine-secrets`, `process-mask`, `manifest-secrets`, `cli-secret` |

## Escrito mas NÃO ativado

- Tarefa do Windows de arranque ao iniciar sessão (`scripts\install-logon-task.ps1`): opcional, nunca é registada sozinha.
- Ligação do MCP a um cliente (por exemplo o Claude Code): opcional, feita pelo utilizador com `heyauto mcp-config`.

## Planeado, Plano B (não existe)

- **Aprovações** antes de envios externos (estado `waiting_approval` e âmbito `approve` só existem como nomes reservados).
- **`claude_task`**: automação que corre uma sessão headless do Claude.
- **`file_watch`**: gatilho quando cai um ficheiro numa pasta.
- **Notificações** (falha, atraso, pedido de aprovação).

## Fora de âmbito

- Multi-utilizador, cloud, editor visual de fluxos.
- Contas com registo, convites, reset de palavra-passe e verificação de email: a app tem um único utilizador local; não se aplica.
