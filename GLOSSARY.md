# Glossário

> Documentação técnica em português (PT-PT); traduções bem-vindas.

- **Automação** — pasta com `automation.yaml` (manifesto) e o script a correr.
- **Execução (run)** — uma corrida de uma automação, com estado e log próprios.
- **Fila** — execuções à espera de vaga; a concorrência é limitada.
- **Kill switch** — paragem geral: cancela execuções e impede novas.
- **Manifesto** — `automation.yaml`: comando, argumentos, horários, limites e configuração.
- **Janela `since`** — intervalo de tempo desde a última execução bem-sucedida (ou limite máximo), entregue ao script em `HEYAUTO_SINCE`.
- **Catch-up** — recuperar execuções agendadas que falharam por o serviço estar parado, dentro de uma janela máxima.
- **Segredo** — valor sensível (chave de API, token) guardado no cofre local DPAPI (`wincred:<nome>`) ou no Bitwarden (`bws:<uuid>`); o manifesto só tem a referência e o script recebe o valor como variável de ambiente.
- **Rascunho (draft)** — modo em que o script prepara a ação externa sem a enviar.
