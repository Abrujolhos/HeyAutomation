# Failure demo

## O que faz

Falha sempre, de propósito. Escreve uma mensagem clara em stderr e sai com código 1. Serve para ver na interface como aparece uma falha, com o log e o motivo, e para o disjuntor disparar à terceira falha seguida.

## Configuração

Nenhuma. Só tem o gatilho manual e nunca deve ter horário.

## Como testar em seco

```
npm run heyauto -- validate failure-demo
```

Depois lançar uma execução manual pela interface. O resultado esperado é o estado "falhou".

## Modos de falha

É o próprio modo de falha: falha sempre.
