# Resolução de problemas

> Documentação técnica em português (PT-PT); traduções bem-vindas.

| Sintoma | Causa | O que fazer |
|---|---|---|
| `HeyAutomation is already running (pid N); lock ...\service.lock` | outra instância viva com a mesma pasta de dados | usa a que está a correr, ou termina o processo `node` com esse pid |
| O serviço não arranca e a consola fica vazia (porta ocupada) | `EADDRINUSE`: a porta já está em uso por outro programa. O erro só vai para `data\logs\service.log`, não para a consola | ler `service.log`; mudar `HEYAUTO_PORT` ou fechar o outro programa. O serviço sai com código 1 e liberta o lock |
| Lock de um serviço que morreu | `service.lock` com pid morto | nada: a instância seguinte assume-o sozinha (também se o pid foi reciclado depois de um reinício) |
| `Build missing: ...\dist\index.js` ao correr `start.ps1` | falta compilar | `npm run build` |
| `heyauto init`: "user already exists" | já há utilizador | `heyauto init --reset` troca a palavra-passe e termina todas as sessões |
| Login devolve 429 | 5 falhas seguidas | esperar o `Retry-After` (30 s a 15 min) |
| 403 "Forbidden host" | pedido com `Host` que não é `127.0.0.1` nem `localhost` | usar `http://127.0.0.1:<porta>` |
| 403 "Cross-origin request refused" | pedido por cookie com `Origin` diferente | fazer o pedido a partir da própria UI, ou usar um token |
| 403 "Missing scope: X" | o token não tem o âmbito | criar outro token com o âmbito certo |
| Ferramenta MCP "not found" | o token não tem o âmbito dessa ferramenta (a lista é filtrada) | ver a tabela de `docs/API.md` |
| 409 `version_conflict` ao guardar a configuração | alguém guardou antes de ti | recarregar e repetir |
| Execução `skipped` | `kill switch engaged`, `automation is paused (manual run needs force)` ou `overlap` com execução ativa | ver o motivo na própria execução |
| Automação em pausa sem a teres pausado, motivo `circuit_breaker` | 3 falhas seguidas | ler o log da última falha, corrigir, retomar |
| Execução `lost` | o serviço morreu com a execução a correr | ver `service.log`; a execução não se repete sozinha, corre-a à mão se for preciso |
| Execução `missed` | horários perdidos fora do `catchup_window_hours` | corre à mão; ajusta a janela se fizer sentido |
| `validate` falha com "README.md: missing (rule 9)" | falta o `README.md` na pasta da automação | escrevê-lo |
| Manifesto recusado: "contains whitespace", shells, `.bat` | regras do manifesto | `command` só o executável, `args` em lista, sem shell |
| Um horário não corre | automação em pausa, kill switch ligado, ou o manifesto tem erro (ver `heyauto validate`) | corrigir; o serviço recarrega os manifestos de 15 em 15 s |
| `ExperimentalWarning: SQLite` | `node:sqlite` é experimental no Node 24 | esperado, ignorar |

Registos: `data\logs\service.log` (serviço), `data\logs\service-console*.log` (o que o node escreve antes do registo arrancar, só com `start.ps1`), `data\logs\<runId>.log` (cada execução). Estado da base de dados: `data\db.sqlite` (podes abri-la só para leitura com qualquer cliente SQLite; não a edites com o serviço a correr).

Reposição: parar o serviço, restaurar `data\backups\db-AAAAMMDD.sqlite` para `data\db.sqlite` (e `automations-AAAAMMDD` para a pasta das automações se for preciso), arrancar.
