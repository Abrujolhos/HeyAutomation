# Roteiro

> Documentação técnica em português (PT-PT); traduções bem-vindas.

Estado do projeto: alpha, Windows primeiro. Esta lista junta o que está por fazer; o que já existe está em `FEATURES.md`.

## Funcionalidades planeadas

- Aprovações antes de envios externos: o estado `waiting_approval` e o âmbito `approve` existem só como nomes reservados. Levantar em `src/engine/mode.ts` (`effectiveMode`) a regra de que automações com `sends_external: true` correm sempre em rascunho.
- `claude_task`: automação que corre uma sessão headless do Claude.
- `file_watch`: gatilho quando cai um ficheiro numa pasta.
- Notificações (falha, atraso, pedido de aprovação).

## Segurança (ver `SECURITY.md`)

- Cookie de sessão não isolado por porta.
- Validade e rotação de tokens.
- Revisitar a confiança em `set_config` por MCP.
- Pipe do mutex ocupável por outro processo do mesmo utilizador.
- ACL em cache: uma alteração de ACL sem mudar o mtime da pasta só é vista após 5 min (ou ao reiniciar o serviço).
- Gate de ACL: extrair caminhos absolutos em qualquer posição do argumento (`/LOG+:D:\..`, `-o:D:\..`, `--x=@D:\..`, `/in:file:///..`).
- Gate de ACL: chamar o PowerShell por caminho absoluto (`%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe`) e não pelo PATH.
- `aclProblems`: fechar também no caso de a pasta ser apagada entre duas resoluções (ler o pai).
- Verificar a ACL do ficheiro de script, não só da pasta.

## Melhorias conhecidas

- `heyauto init` imprime sempre `http://127.0.0.1:4747/`, mesmo com `HEYAUTO_PORT` diferente.
- Porta ocupada: o serviço sai com código 1 mas só escreve o motivo em `service.log`; devia escrevê-lo também no stderr.
- A cópia diária da base de dados é feita no primeiro arranque do dia e não é renovada nesse dia. Fazer a cópia também ao parar, ou renovar a cada hora.
- A razão da falha mostrada na UI é só `exit code N`; mostrar a última linha de stderr.
- O script `scripts\open.ps1` deve ser o ponto de entrada de qualquer atalho que abra a UI, porque só abre o browser se a porta pertencer ao `node` do `service.lock`.

## Segredos

- Testar com o `bws` real (os testes usam um executável falso). O `bws` não tem `--state-dir`: usamos `BWS_CONFIG_FILE` com `[profiles.default] state_dir`; confirmar o formato e se precisa de mais variáveis de ambiente (`USERPROFILE`, `APPDATA`) que o ambiente mínimo não passa.
- A UI só aceita segredos de uma linha; multi-linha (certificados) só pela CLI com stdin.
- Exportar e importar o cofre entre máquinas (hoje só manual).
- Avisar quando um segredo `wincred` tem mais de N dias; mostrar `secret check` na UI.

## Fora de âmbito

- Multi-utilizador, cloud, editor visual de fluxos.
- Contas com registo, convites, reset de palavra-passe e verificação de email: a app tem um único utilizador local.
