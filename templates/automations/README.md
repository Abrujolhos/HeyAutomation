# Automações

Esta pasta tem uma pasta por automação. O HeyAutomation lê o `automation.yaml` de cada uma, agenda e executa os scripts, e guarda os logs e resultados na pasta de dados (`HEYAUTO_DATA_DIR`).

Os scripts ficam só localmente. Esta pasta é um git local sem remoto (criado por `heyauto workspace init`), com cópia diária em `<dados>\backups`. O código da app está noutro sítio e não inclui esta pasta.

## O que está aqui

- `RULES.md`: as regras de criação. Ler antes de escrever uma automação.
- `_template`: ponto de partida, usado por `npm run heyauto -- new <id>`. Não é carregado como automação.
- `hello-heartbeat`: exemplo que corre com sucesso e escreve um relatório curto. Só manual.
- `failure-demo`: exemplo que falha sempre, para ver o fluxo de falha. Só manual.

## Comandos

Correm na pasta da app:

```
npm run heyauto -- new <id> [--sends-external]   cria uma automação nova a partir do _template
npm run heyauto -- validate [id]                 valida os manifestos e as regras mecânicas
npm run heyauto -- workspace init                semeia esta pasta (não sobrescreve nada)
```

## Contrato de um script

O script recebe tudo por variáveis de ambiente `HEYAUTO_*` e comunica por eventos no stdout (`::heyauto::{json}`). O detalhe está na regra 4 e na regra 8 do `RULES.md`.
