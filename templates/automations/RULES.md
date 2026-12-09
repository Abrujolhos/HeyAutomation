# Regras das automações

Estas regras valem para toda a automação que vive nesta pasta. O comando `npm run heyauto -- validate` verifica as que são mecânicas. As outras são para quem escreve a automação, seja uma pessoa ou um assistente de IA.

1. **Uma pasta por automação.** O `id` é o nome da pasta, em kebab-case (`relatorio-semanal`). Pastas que começam por `_` ou `.` são ignoradas.
2. **`automation.yaml` obrigatório**, com `name`, `description` (no máximo 200 caracteres), `command` mais `args` em lista, `timeout_sec`, `triggers` e `sends_external`. O executável vai em `command`, nunca uma linha de shell, e não se usam `cmd`, `powershell`, `bash`, `sh`, `.bat` nem `.cmd`.
3. **Nunca segredos** no repositório, no manifesto, na configuração, nos argumentos ou nos logs. Declara-se no manifesto só a referência, `secrets: { ENV_NAME: "wincred:nome" }` (cofre local do HeyAutomation, `heyauto secret set nome`) ou `bws:<uuid>` (Bitwarden Secrets Manager, opcional), e o script lê `ENV_NAME` do ambiente. O valor só existe no processo da execução; `ENV_NAME` não pode começar por `HEYAUTO_` nem repetir uma chave de `env`. Se o script escrever o valor no log, o serviço substitui-o por `***` (valores com 6 ou mais caracteres), mas não contes com isso: não imprimas segredos.
4. **O script lê o contrato `HEYAUTO_*`** e não faz perguntas interativas. Variáveis: `HEYAUTO_RUN_ID`, `HEYAUTO_AUTOMATION_ID`, `HEYAUTO_MODE` (`draft` ou `live`), `HEYAUTO_SINCE` (início da janela, pode vir vazio), `HEYAUTO_OUT_DIR` (resultados da execução), `HEYAUTO_DOCS_DIR` (documentos da automação em `<documentos>\<id>`, ver `HEYAUTO_DOCUMENTS_DIR`), `HEYAUTO_CONFIG_FILE` e `HEYAUTO_PARAMS_FILE`.
5. **Código de saída 0 só em sucesso real.** Numa falha, o script escreve uma mensagem clara em stderr (o que falhou e porquê) e sai com código diferente de 0.
6. **Idempotente.** Repetir a mesma janela (`HEYAUTO_SINCE`) não duplica nada. Usar uma chave de deduplicação, por exemplo o nome do ficheiro de resultado derivado da janela.
7. **Se `sends_external` é verdadeiro**, o script tem de respeitar `HEYAUTO_MODE=draft`: em `draft` não envia nada, só prepara. O manifesto declara o modo (`mode: draft_only` por omissão). Passar a `live` ou a `auto` só com a aprovação expressa do utilizador.
8. **No fim, emitir `summary`** e pôr os resultados (relatórios, ficheiros) em `HEYAUTO_OUT_DIR`, cada um com um evento `output`. Os eventos são linhas no stdout com o prefixo `::heyauto::` seguido de JSON:
   - `::heyauto::{"type":"summary","text":"..."}`
   - `::heyauto::{"type":"output","kind":"report","path":"<caminho absoluto>","title":"..."}`
   - `::heyauto::{"type":"progress","pct":50,"message":"..."}`
9. **`README.md` na pasta**: o que faz, configuração, como testar em seco, modos de falha. O `validate` falha se faltar.
10. **Adotar um script existente** só com a aprovação do utilizador, com backup, por um invólucro com `external: true`, sem editar o original, e em paralelo com o agendamento antigo até ele validar. Nunca mover nem editar o original sem perguntar.
11. **Antes de dar por pronta**: `npm run heyauto -- validate` limpo e uma execução manual com o log verificado. Horários e envios reais só se ligam depois de o utilizador aprovar.
12. **Valores de configuração em `args`.** Um placeholder `{{config.x}}` é recusado se o valor tiver mudanças de linha ou outros caracteres de controlo, ou se o argumento já renderizado começar por um hífen (`-` ou travessões Unicode como `—`, `–`; seria lido como opção), mesmo que venha depois de um placeholder vazio. Um argumento que é só `{{config.x}}` também é recusado se o valor começar por `/` (opção de ferramentas Windows). Valores com hífen ou tipo caminho levam sempre prefixo: `--k={{config.x}}`, `--path={{config.x}}`.
13. **`command` com caminho absoluto.** Escrever o executável por inteiro (`C:\Program Files\nodejs\node.exe`, `C:\Python313\python.exe`) em vez de `node` ou `python`: assim o serviço não depende do `PATH`, e um executável com o mesmo nome noutra pasta não é apanhado.
14. **Fora de âmbito**: o envio de mensagens em massa para listas de contactos deve fazer-se pela aplicação própria desse serviço, não por uma automação local, e os scripts de infraestrutura não entram aqui.

## Como criar uma automação nova

```
npm run heyauto -- new <id> [--sends-external]
npm run heyauto -- validate <id>
```

O primeiro comando cria a pasta a partir de `_template` (manifesto válido, só gatilho manual, modo `draft_only`). Depois escreve-se o script em `run.mjs`, preenche-se o `README.md`, valida-se e corre-se uma vez em modo `draft`.

## Onde ficam as coisas

- Os scripts ficam só aqui, localmente. Esta pasta é um git local sem remoto e há cópia diária em `<dados>\backups`.
- Os documentos que as automações produzem ou recebem ficam em `<documentos>\<id>`.
- Tarefas agendadas do Windows só se for mesmo preciso, e só chamam scripts que vivem na pasta de trabalho do HeyAutomation.
