# HeyAutomation

[English](README.md)

Serviço local para Windows que agenda e corre os teus scripts num só sítio: fila, logs por execução, pausa por automação, kill switch geral, configuração por automação, interface web, API REST e servidor MCP para um assistente de IA. Só escuta em `127.0.0.1`.

> **Estado: alpha, Windows primeiro.** Um só utilizador, uma só máquina. O núcleo está construído e testado, mas há arestas por limar e podem existir alterações incompatíveis. Não é para expor numa rede.

## Funcionalidades

- Agendamento cron com fuso, `at_boot` e catch-up (horários perdidos dentro da janela colapsam numa execução).
- Fila, concorrência global, política `overlap`, `locks`, repetição com jitter, janela `since`.
- Kill switch geral, pausa por automação e disjuntor à 3.ª falha seguida.
- Logs UTF-8 por execução, em direto na UI, e eventos `::heyauto::{json}`.
- API REST com tokens por âmbito e OpenAPI 3.1; servidor MCP filtrado por âmbito.
- Segredos cifrados com DPAPI (`wincred`) ou Bitwarden Secrets Manager (opcional), mascarados nos logs.
- Modo rascunho para automações que enviam para fora; aprovações planeadas.

## Instalação e arranque rápido

Requisitos: Windows 10/11, Node.js 24 ou superior, PowerShell. O Windows 10/11 é, por agora, a única plataforma suportada; Linux e macOS ainda não são suportados (contribuições são bem-vindas). O CI corre só em Windows.

```
git clone https://github.com/Abrujolhos/HeyAutomation.git
cd HeyAutomation
npm ci
npm run build
npm run heyauto -- workspace init
npm run heyauto -- init
npm start
```

Abre <http://127.0.0.1:4747/>. Por omissão os dados ficam em `%USERPROFILE%\HeyAutomation` (muda com `HEYAUTO_HOME`). Mais em [INSTALL.md](INSTALL.md) e [USAGE.md](USAGE.md) (inglês).

## Segurança

Só escuta em loopback, valida `Host` e `Origin`, usa tokens revogáveis por âmbito, recusa arrancar se outros utilizadores do Windows puderem escrever nas pastas, e executa comandos sem shell. Ver [SECURITY.md](SECURITY.md) e `docs/SECURITY.md`.

## Os teus scripts nunca fazem parte do repositório

As pastas `automations/`, `data/` e `documents/` ficam fora do código da aplicação e estão no `.gitignore`.

## Onde ficam os teus dados

Por omissão a raiz do espaço de trabalho é `%USERPROFILE%\HeyAutomation` (ou a pasta definida em `HEYAUTO_HOME`). Lá dentro, `data`, `automations`, `documents`, `private` e `secrets` nunca fazem parte do repositório. No arranque e em `heyauto init`, uma proteção cria `private/`, escreve um `.gitignore` com `*` na raiz (só se não existir) e avisa se a raiz estiver dentro de uma árvore git.

## Documentação, contribuições e licença

A documentação técnica está em `docs/` (português). Ver [CONTRIBUTING.md](CONTRIBUTING.md). Licença [MIT](LICENSE).
