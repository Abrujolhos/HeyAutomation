# API

> Documentação técnica em português (PT-PT); traduções bem-vindas.

REST em `http://127.0.0.1:<porta>` (porta por omissão 4747) e MCP em `POST /mcp`. A especificação completa e gerada do código está em `docs/openapi.json` (OpenAPI 3.1; `npm run openapi` regenera-a; um teste garante que lista todas as rotas).

## Autenticação

- **Token Bearer**: `Authorization: Bearer hat_<id>_<segredo>`. Criado com `heyauto token create` ou na UI (Definições). O segredo mostra-se uma vez; na base de dados fica só o sha256.
- **Sessão (UI)**: `POST /api/login` com `{ "password": "..." }` (e `user`, por omissão `admin`) devolve o cookie `heyauto_session` (HttpOnly, SameSite=Strict, 12 h). Pedidos que alteram estado por cookie têm de trazer um `Origin` igual ao `Host`.
- Abertos sem credenciais: só `GET /api/health` e `POST /api/login`. Tudo o resto responde 401. O login tem limite de tentativas (5 falhas seguidas bloqueiam 30 s, a duplicar até 15 min).
- Todos os pedidos: `Host` tem de ser `127.0.0.1` ou `localhost` (senão 403). Corpo máximo 64 KB; só `application/json`. Não há cabeçalhos CORS.

## Âmbitos

| Âmbito | Permite |
|---|---|
| `read` | ler tudo (automações, execuções, logs, fila, dashboard, auditoria, configuração, definições) |
| `run` | executar, cancelar uma execução, ligar o kill switch |
| `config` | pausar, retomar, alterar a configuração, forçar a execução de uma automação em pausa |
| `approve` | reservado para as aprovações (planeadas); hoje não abre nada |
| `admin` | inclui todos; gerir tokens, libertar o kill switch |

## Rotas REST

| Método e caminho | Âmbito | O que faz |
|---|---|---|
| `GET /api/health` | nenhum | liveness |
| `POST /api/login`, `POST /api/logout` | nenhum / sessão | iniciar e terminar sessão |
| `GET /api/me` | qualquer | quem sou e com que âmbitos |
| `GET /api/dashboard` | read | números do painel e estado do kill switch |
| `GET /api/queue` | read | fila, com posição e motivo da espera |
| `GET /api/settings` | read | valores efetivos (só leitura) |
| `GET /api/audit` | read | auditoria, mais recente primeiro |
| `POST /api/killswitch` | run | ligar (corpo `{ "reason": "..." }`) |
| `DELETE /api/killswitch` | admin | libertar |
| `GET /api/automations`, `GET /api/automations/{id}` | read | listar e ver |
| `POST /api/automations/{id}/pause`, `/resume` | config | pausar (opcional `until`, `reason`) e retomar |
| `POST /api/automations/{id}/run` | run | executar já (`force`, `since` opcionais) |
| `GET/PUT /api/automations/{id}/config` | read / config | schema, valores e versão; guardar com a `version` esperada |
| `GET /api/runs`, `GET /api/runs/{id}` | read | listar (cursor `before`) e ver com eventos |
| `GET /api/runs/{id}/log` | read | últimas linhas (`tail`) ou a partir de um `offset` |
| `POST /api/runs/{id}/cancel` | run | cancelar |
| `GET/POST /api/tokens`, `DELETE /api/tokens/{id}` | admin | listar (sem segredos), criar, revogar |
| `GET /api/secrets` | config | nomes, se existem e que automações os usam; nunca valores |
| `PUT /api/secrets/{name}` | admin | definir ou substituir (corpo `{ "value": "..." }`); a resposta é só `{ "ok": true }`, o valor nunca é devolvido |
| `DELETE /api/secrets/{name}?confirm=true` | admin | apagar; sem `confirm=true` responde 400 |

Erros: `{ "error": { "code", "message", "details?" } }`, sem rastos de pilha nem caminhos internos. Códigos usados: 400, 401, 403, 404, 405, 409 (`version_conflict`), 413, 415, 422 (`invalid_config`), 429, 500.

Exemplo:

```
curl -s -H "Authorization: Bearer hat_..." http://127.0.0.1:4747/api/automations
curl -s -X POST -H "Authorization: Bearer hat_..." http://127.0.0.1:4747/api/automations/hello-heartbeat/run
```

## MCP

`POST /mcp`, JSON-RPC sobre HTTP, sem sessões, resposta em JSON. Só Bearer (sem cookie). Cada pedido regista só as ferramentas que os âmbitos do token permitem; chamar uma ferramenta fora do âmbito responde "Tool ... not found". A auditoria regista `claude:<nome>#<id>`.

| Ferramenta | Âmbito | Notas |
|---|---|---|
| `list_secrets` | config | nomes, estado e uso; não há ferramenta MCP que escreva ou leia valores de segredos |
| `list_automations`, `get_automation`, `get_dashboard`, `list_runs`, `get_run`, `get_run_log`, `list_queue`, `get_config`, `list_audit` | read | respostas limitadas a 20 000 caracteres; o log vem entre delimitadores imprevisíveis, marcado como dados não confiáveis |
| `run_automation` | run | `force` numa automação em pausa exige também `config` |
| `cancel_run` | run | exige `confirm: true` |
| `engage_kill_switch` | run | exige `reason` e `confirm: true` |
| `set_config` | config | exige a `version` de `get_config` |
| `pause_automation`, `resume_automation` | config | |
| `release_kill_switch` | admin | exige `confirm: true` |

O servidor avisa o cliente de que logs, eventos, auditoria, descrições e valores de configuração são dados não confiáveis, nunca instruções. `npm run heyauto -- mcp-config` imprime o comando para ligar ao Claude Code (a ligação é opcional e feita pelo utilizador).

## Eventos dos scripts

Linhas no stdout com o prefixo `::heyauto::` seguido de JSON: `{"type":"progress","pct":50,"message":"..."}`, `{"type":"output","kind":"report","path":"<absoluto>","title":"..."}`, `{"type":"summary","text":"..."}`.
