# Changelog

> Documentação técnica em português (PT-PT); traduções bem-vindas.

## Não lançado

- Correção: `readAcls`, o ajudante `wincred` e a leitura do `startTime` passam ao `powershell.exe` 5.1 um ambiente mínimo (`src/security/psenv.ts`) sem `PSModulePath`. Com o serviço lançado a partir do PowerShell 7 o `PSModulePath` herdado impedia o 5.1 de carregar `Microsoft.PowerShell.Security` e o `Get-Acl` falhava (a proteção por ACL fechava por defeito, mas o arranque ficava bloqueado).
- Workspace guard: on service start and `heyauto init`, creates `<root>/private`, writes a `*` `.gitignore` at the workspace root if missing, and warns when the root is inside a git work tree. Repo `.gitignore` now also ignores `private/`, `*login*.txt`, `*credentials*`, `*.secret`, `*.token`.
- Duração da sessão da UI configurável com `HEYAUTO_SESSION_HOURS` (1 a 8760 h, por omissão 12).

## Não lançado (preparação para publicação)

- Licença MIT, `SECURITY.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, modelos de issue e de PR, CI (só Windows; Linux e macOS ainda não são suportados) e Dependabot.
- A raiz por omissão passa a ser `%USERPROFILE%\HeyAutomation` (antes `D:\HeyAutomation`); nova variável `HEYAUTO_HOME`. Quem já usa outra pasta tem de definir `HEYAUTO_HOME` (ou as três `HEYAUTO_*_DIR`).
- Símbolo da interface substituído por um símbolo neutro; documentação despersonalizada; README, INSTALL, USAGE e SECURITY da raiz em inglês.
- Removidos documentos internos de trabalho (planos, diário, evidências); o backlog passou para `docs/ROADMAP.md`.

## Não lançado (`fix/bws-hardening`)

- `bws`: o gate de ACL passa a cobrir todos os antecessores até à raiz da unidade (só direitos de trocar, apagar ou renomear); caminhos UNC, `\\?\` e `\\.\` recusados na CLI e no arranque antes de qualquer `realpath`; só `.exe` (`.cmd`, `.bat`, `.com` e sem extensão recusados), com `realpathSync.native`.
- Motor: se `recordPid` falhar com segredos, espera-se pela morte da árvore do filho (`cancel`) antes de libertar a vaga; teste com cancelamento lento prova a ordem.
- Testes de ACL real do `bws` (`icacls`, pastas sob `D:/Temp`, só em Windows).

## Não lançado (`fix/review-secrets`)

- `bws`: `secret config --bws-path` exige caminho absoluto (vazio ou relativo recusados; sem caminho o provider fica indisponível, `bws path not configured`); antes de cada arranque o binário tem de existir, ser ficheiro e (ele e a pasta) passar o gate de ACL, senão `bws: executable path not safe`.
- Resolvedor de segredos: uma falha parcial já não deixa um segredo preso na cache (um `acquire` falhado não guarda resoluções tardias); o pedido partilhado tem o seu próprio tempo limite e cada chamador só espera com o seu sinal (cancelar um não faz falhar nem prende os outros).
- Motor: falha interna ao arrancar com segredos (`finish`, `recordPid`) é registada, cancela o filho, liberta o segredo e termina a execução como `failed`, sem rejeição por tratar que derrube o serviço.

## Não lançado (`feat/secrets`)

- Segredos das automações: campo `secrets` no manifesto (`wincred:nome` ou `bws:<uuid>`), cofre local DPAPI em `<dataDir>\secrets`, Bitwarden Secrets Manager opcional (binário `bws` externo), resolução antes do arranque com falha fechada (`secret_unavailable:<ENV_NAME>`), cache em memória de 60 s, mascaramento `***` no log, nos eventos e no erro (valores partidos entre blocos incluídos).
- `heyauto secret set|list|rm|check|config` (o valor nunca por argumento), `GET/PUT/DELETE /api/secrets`, ferramenta MCP `list_secrets`, página Segredos na UI; auditoria `secret.set`/`secret.rm` sem valores.
- As cópias diárias não incluem `secrets/`.

## Não lançado (`feat/core`)

- Correções da revisão Codex (`fix/codex-review`): o gate de ACL passa a verificar também os caminhos relativos nos `args` (resolvidos contra o `cwd`, ex.: `node` + `run.mjs`); fora do Windows o cancelamento mata o grupo de processos (SIGTERM e depois SIGKILL) e não só o pid do runner; falha ao abrir/migrar a base de dados depois de a porta estar ligada fecha a porta, liberta o singleton e sai com código 1; o singleton não remove o socket de uma instância viva (liga-se primeiro); erros não tratados (`uncaughtException`/`unhandledRejection`) correm o encerramento normal e saem com 1 (um segundo erro força a saída); o log na UI faz sempre o pedido final depois de a execução terminar; `readLog` aplica `maxBytes` também ao `tail` e nunca parte um carácter UTF-8 (nem salta bytes no `nextOffset`).
- Motor, agendador (catch-up, `at_boot`), disjuntor, pausa e kill switch.
- API REST com OpenAPI, servidor MCP com âmbitos, CLI (`init`, `token`, `new`, `validate`, `workspace init`, `mcp-config`).
- UI (dashboard, automações, execuções, fila, definições, auditoria).
- Instância única, cópias diárias, retenção, scripts de arranque (`start.ps1`, tarefa de logon escrita mas não registada).
- Exemplos `hello-heartbeat` e `failure-demo` e regras das automações.
- Documentação completa.
- Correção: o teste de que o segredo do token não aparece nas listagens falhava ~2 % das vezes (usava `split('_')[2]` num segredo base64url que pode conter `_`); corrigido em `tests/api.test.ts` e `tests/cli-auth.test.ts`.
- Textos de licença OFL das fontes substituídos pelos oficiais.
- Esqueleto inicial do repositório (Task 0).
