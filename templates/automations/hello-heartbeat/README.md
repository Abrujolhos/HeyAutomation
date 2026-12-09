# Hello heartbeat

## O que faz

Escreve um relatório curto (`heartbeat-<janela>.md`) em `HEYAUTO_OUT_DIR` a dizer que o HeyAutomation está vivo, e emite os eventos `output` e `summary`. Não envia nada para fora. Serve para ver o fluxo de uma execução com sucesso.

## Configuração

Nenhuma. Vem só com o gatilho manual. Para correr de 5 em 5 minutos, acrescenta-se ao manifesto o gatilho `- { type: schedule, cron: "*/5 * * * *", tz: Europe/Lisbon }`.

## Como testar em seco

```
npm run heyauto -- validate hello-heartbeat
```

Depois lançar uma execução manual pela interface e abrir o relatório na lista de resultados.

## Modos de falha

Se `HEYAUTO_OUT_DIR` não estiver definido, escreve a causa em stderr e sai com código 1. Repetir a mesma janela não cria um segundo ficheiro.
