# Segurança

> Documentação técnica em português (PT-PT); traduções bem-vindas.

HeyAutomation executa comandos locais no PC do utilizador e expõe uma API. Este documento descreve o que existe, o que protege e o que fica por resolver. Nunca contém valores de segredos.

## Modelo de ameaça

| Quem | Pode | Defesa |
|---|---|---|
| Página web aberta no browser do utilizador (CSRF, DNS rebinding) | pedir coisas a `127.0.0.1` | só `Host` `127.0.0.1` ou `localhost`; `Origin` igual ao `Host` em pedidos com cookie que alteram estado; cookie `SameSite=Strict`; sem CORS; o MCP só aceita Bearer |
| Outro utilizador do mesmo Windows | ler ou alterar a pasta de trabalho (`HEYAUTO_HOME`) | recomendação de ACL (abaixo); não aplicada por nós |
| Outro programa na rede local | ligar-se ao serviço | só escuta em loopback |
| Conteúdo de logs, eventos, descrições, configuração (escrito por scripts ou por terceiros) | induzir o Claude a agir (prompt injection) | o MCP marca estes dados como não confiáveis, delimita o log com marcas imprevisíveis, e as ferramentas destrutivas exigem `confirm: true` |
| Um token roubado | usar a API com os seus âmbitos | âmbitos mínimos, revogação imediata, auditoria com o nome e o id do token |
| Manifesto errado ou hostil | executar um shell ou sair da pasta | validação estrita: `shell: false`, shells e `.bat`/`.cmd` recusados, `cwd` tem de ficar na pasta da automação (salvo `external: true`), variáveis `HEYAUTO_*` reservadas |
| Script que enche o disco ou fica pendurado | esgotar recursos | log limitado, `timeout_sec`, árvore de processos terminada, retenção de logs |
| Outro utilizador ou outra máquina com cópia da pasta de dados | ler os segredos das automações | cofre cifrado com DPAPI (`CurrentUser`): os blobs só abrem neste utilizador, nesta máquina |
| Script (ou o seu log) que imprime um segredo | fazer o valor chegar à base de dados, à API, ao MCP ou ao Claude | o serviço substitui o valor por `***` no log, nos eventos e na linha de erro; a API, o MCP e a UI nunca devolvem valores |

Fora do modelo: quem já tem controlo da conta Windows do utilizador (pode ler a base de dados, editar os scripts e correr o que quiser).

## Autenticação e âmbitos

- Palavra-passe local (12 a 256 caracteres), guardada com scrypt (N=2^17, sal de 16 bytes por utilizador). Hashes antigos com N menor continuam a verificar-se. Utilizador inexistente gasta o mesmo tempo (sem enumeração).
- Login com limite de tentativas: 5 falhas seguidas bloqueiam 30 s, a duplicar até 15 min.
- Sessões: 256 bits aleatórios; na base de dados só fica o sha256. Duram 12 h. Trocar a palavra-passe termina todas as sessões.
- Tokens `hat_<id>_<segredo>`: o segredo só se mostra na criação; verificação em tempo constante; revogáveis.
- Âmbitos `read`, `run`, `config`, `approve`, `admin` (`admin` inclui os outros). O token do Claude nunca deve ter `approve` nem `admin`. `approve` não abre nada hoje.
- Negar por defeito: só `GET /api/health` e `POST /api/login` estão abertos. Um teste percorre o `openapi.json` e confirma 401 em todas as outras rotas.

## Host, Origin e cabeçalhos

Verificação de `Host` em todos os pedidos (incluindo UI e MCP). Cabeçalhos em todas as respostas: `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, e CSP restritiva na API. Corpo máximo 64 KB. Erros sem rastos de pilha nem caminhos.

## Execução de scripts

`shell: false`, argumentos em lista. Variáveis de ambiente do contrato `HEYAUTO_*`. Árvore de processos terminada com `taskkill /PID <pid> /T /F` (cancelar, timeout, kill switch e paragem do serviço). Automações que enviam para fora correm em modo `draft` por omissão; `live` ou `auto` só com confirmação expressa no manifesto.

## Onde ficam os segredos

Nunca no repositório, nos manifestos, na configuração, nos argumentos, nos logs nem na base de dados. A base de dados guarda só hashes (palavra-passe, sessões, tokens). A configuração por automação vai para a base de dados em claro: não ponhas segredos lá. Os segredos das automações têm um mecanismo próprio (abaixo).

## Segredos das automações (`secrets:`)

O manifesto declara só referências: `secrets: { ENV_NAME: "wincred:nome" | "bws:<uuid>" }`. O valor é resolvido pelo serviço mesmo antes de arrancar o processo e entra apenas no ambiente do processo filho.

**Fornecedores**
- `wincred` (padrão): blobs cifrados com DPAPI (`ProtectedData`, âmbito `CurrentUser`, entropia fixa da app) em `<dataDir>\secrets\<nome>.bin`. O PowerShell é chamado pelo caminho absoluto de `System32`, com `-NoProfile -NonInteractive`, ambiente reduzido, e o valor passa pelo STDIN em base64, nunca pelos argumentos. Escrita atómica (temporário e `rename`). Nomes: `^[A-Za-z0-9._-]{1,64}$`, sem `..`, sem ponto no início ou no fim, sem nomes reservados do Windows; guardam-se em minúsculas. Máximo 16 KiB por valor.
- `bws` (opcional, Bitwarden Secrets Manager): corre o `bws` externo (caminho em `secrets.bws_path`), com `shell: false`, só `secret get <uuid> --output json`, nunca `bws run`. O token (`BWS_ACCESS_TOKEN`) vem do wincred (nome em `secrets.bws_token_ref`, por omissão `bws-token`) e vai só para esse processo, num ambiente mínimo (`SystemRoot`, `PATH`, `BWS_CONFIG_FILE`). O `bws` não tem a opção `--state-dir`: o estado fica em `<dataDir>\secrets\bws-state` através de um ficheiro de configuração gerado (`state_dir`). Tempo limite de 10 s, o processo é morto. O serviço não inclui nem redistribui o `bws`. O caminho tem de ser **absoluto** (`secret config --bws-path`); sem caminho configurado o provider `bws` fica indisponível (`bws path not configured`) e nunca se procura no `PATH`. Antes de cada arranque o ficheiro tem de existir e ser um ficheiro, e o caminho real do binário e da pasta dele passam pelo mesmo gate de ACL das automações; se outro utilizador os puder alterar, falha fechada com `bws: executable path not safe` e o `bws` não arranca. O caminho tem de terminar em `.exe` (o `.cmd`, `.bat` e `.com` são recusados, tal como o destino de uma ligação simbólica com outra extensão), é resolvido com `realpathSync.native`, e os caminhos de rede e de dispositivo (tudo o que começa por duas barras: `\\servidor\partilha`, `\\?\`, `\\.\`) são recusados antes de qualquer acesso ao disco, na CLI e no arranque, para não haver autenticação NTLM contra um servidor. Também todos os antecessores da pasta, até à raiz da unidade, são verificados, mas só quanto a direitos que permitem trocar, apagar ou renomear (criar ficheiros ou subpastas na raiz do `C:` não conta).

**Garantias**
- Falha fechada: se um segredo não resolve, a execução fica `failed` com `secret_unavailable:<ENV_NAME>` e o processo não arranca. O motivo nunca traz o valor nem a referência.
- Ordem do ambiente: herdado do serviço, depois `env` do manifesto, depois segredos, e por fim o contrato `HEYAUTO_*` (que ganha sempre). `ENV_NAME` não pode começar por `HEYAUTO_` nem repetir uma chave de `env` (sem distinguir maiúsculas, como o Windows).
- Cache só em memória, validade de 60 s, libertada quando termina a execução que a usava.
- Mascaramento: no log, nos eventos e na linha de erro, qualquer ocorrência literal de um valor com 6 ou mais caracteres vira `***`, mesmo partida entre blocos de saída. Também se mascaram a forma multi-linha com CRLF, cada linha longa de um valor multi-linha, a forma escapada em JSON e a codificada em URL.
- A API (`GET /api/secrets`, `PUT`, `DELETE`), o MCP (`list_secrets`) e a UI só devolvem nomes e estado. Escrever e apagar exige `admin`; listar exige `config`. Nenhuma ferramenta MCP escreve segredos. A CLI nunca aceita o valor como argumento (stdin ou prompt oculto). A auditoria (`secret.set`, `secret.rm`) regista o ator e o nome, nunca o valor.
- Os modos `draft` e `live` não mudam nada: os segredos resolvem sempre (a automação precisa deles).
- `<dataDir>\secrets` não entra nas cópias (a cópia da BD e a das automações não o incluem; uma pasta `secrets/` dentro de uma automação também fica de fora). Exportar é manual.

**Limites (o que NÃO protege)**
- DPAPI protege contra outros utilizadores e outras máquinas, não contra código do mesmo utilizador: qualquer processo que corra como o utilizador pode desencriptar os blobs. Um script de automação é código do utilizador.
- O script recebe o valor em claro no ambiente e pode escrevê-lo onde quiser (um ficheiro, a rede, uma forma codificada que não conhecemos como base64). O mascaramento é uma rede de segurança contra fugas por engano, não uma fronteira de segurança.
- Valores com menos de 6 caracteres não se mascaram.
- Quem tem o âmbito `admin` pode substituir ou apagar segredos (não os consegue ler). Quem consegue editar o manifesto ou o script de uma automação consegue fazê-la imprimir um segredo que ela referencie.
- Um processo filho que escreva o segredo em ficheiros de `HEYAUTO_OUT_DIR` ou `HEYAUTO_DOCS_DIR` não é mascarado.
- O `bws` real não foi testado nesta versão (os testes usam um executável falso); ver `docs/ROADMAP.md`.

## Recomendação de ACL local (não aplicada)

O comando `heyauto init` imprime-a no fim. O HeyAutomation não a corre por ti:

```
icacls "%USERPROFILE%\HeyAutomation" /inheritance:r /grant:r "%USERNAME%:(OI)(CI)F" SYSTEM:(OI)(CI)F Administrators:(OI)(CI)F
```

Corre-a uma vez, numa consola elevada, se partilhares o PC com outros utilizadores.

## Pendente e limitações conhecidas

- **O cookie de sessão não é isolado por porta.** Os cookies não distinguem portas: outro serviço em `127.0.0.1` ou `localhost` noutra porta partilha o cookie `heyauto_session` e, se for malicioso, pode lê-lo (o HttpOnly protege só contra scripts do browser). Mitigação possível: prefixo `__Host-` (exige HTTPS) ou nome com a porta.
- **Nome do pipe do mutex (B2).** Outro processo do mesmo utilizador pode ocupar o named pipe `heyautomation-<hash>` antes do serviço; o serviço recusa arrancar (nega serviço, sem execução de código). Aceite por agora; mitigação possível: ACL no pipe ou nome com segredo guardado na pasta de dados.
- **Os tokens não expiram.** Só se revogam. Falta validade configurável e rotação.
- **`set_config` por MCP e confiança.** Quem tem o âmbito `config` altera os valores que os scripts leem; um valor malicioso pode mudar o comportamento de um script. O token do Claude só deve ter `config` quando fizer falta e `set_config` deve ficar em "perguntar".
- **Ligar o kill switch só pede `run`**, para o Claude o poder fazer em emergência; libertar exige `admin`.
- Sem TLS (loopback). Sem limite de pedidos para além do login. Sem aprovações antes de envios externos (planeado).

## O que não é feito automaticamente

- A tarefa de arranque ao iniciar sessão (`scripts\install-logon-task.ps1`) nunca é registada sozinha.
- O servidor MCP nunca é ligado sozinho à configuração de um cliente.
- A ACL da pasta de trabalho não é alterada sem o utilizador correr o comando (ver acima).

## Reforços da revisão final

- **ACL sobre o caminho real.** A verificação lê a ACL da pasta para onde a junction aponta (não a da junction). Além das pastas do serviço, cada automação (pasta real), o `cwd` real e o comando/`selftest` absoluto são verificados; se algum for gravável por outros, a automação fica inválida (aparece nos erros de carregamento com o motivo) e as outras continuam. Também os caminhos absolutos existentes nos `args` (unidade ou UNC, inteiros ou depois de `--opção=`) passam pela mesma verificação. Um caminho ilegível (unidade inexistente, USB desligada) invalida só essa automação, nunca bloqueia o arranque nem a recarga. `heyauto validate` aplica a mesma guarda (e o mesmo `HEYAUTO_ALLOW_INSECURE_ACL=1`). A leitura da ACL é guardada em cache 5 min por caminho real + mtime (o `realpath` resolve-se sempre). Só as pastas do serviço travam o arranque.
- **Argumentos.** `{{config.x}}` é recusado se o argumento renderizado começar por `-` ou por um travessão Unicode, mesmo depois de um placeholder vazio, ou se começar por `/` vindo do valor (a barra escrita no próprio elemento, `/c={{config.x}}`, é aceite). Valores assim levam prefixo (`--k={{config.x}}`).
- **MCP.** O `error` de uma execução (primeira linha de stderr) sai sempre como `untrusted_error` e as instruções do servidor dizem que é dado não fiável.
- **`scripts\stop.ps1`.** Só termina o pid se a hora de criação coincidir com `startedAt` do `service.lock` e se o processo for dono da porta; recusas saem com código 2 e o motivo no stderr.
- **Cópia diária.** `**/x` no `.gitignore` apanha `x` a qualquer profundidade, incluindo a pasta do próprio `.gitignore`.
- **ACL: nomes não ASCII e fecho por defeito.** O PowerShell recebe e devolve os caminhos em base64 de JSON UTF-8 (a codepage OEM estragava `ação`, `Relatórios`) e o resultado liga-se ao pedido por índice, não pelo texto devolvido. Um caminho que não devolve entradas nem erro conta como problema (`ACL unreadable`). Nos `args` também se extraem caminhos de `file:///D:/...`, `/in:D:\...` e `@D:\...`. A cache tem no máximo 500 entradas (chave = caminho real, mtime dentro da entrada).
- **Backlog (ACL de ficheiros).** Verificar a ACL do ficheiro de script, não só da pasta: um ficheiro movido para a pasta pode manter `Authenticated Users:(I)(M)`.
- **Limite aceite (cache).** A cache pode mostrar um veredicto "seguro" até 5 min depois de uma ACL ser enfraquecida (mudar só a ACL pode nem alterar o mtime). Aceitável; documentado.
