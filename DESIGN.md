# DESIGN.md: HeyAutomation UI

> Documentação técnica em português (PT-PT); traduções bem-vindas.

Os tokens abaixo vivem em `ui/src/theme.css` como variáveis CSS. **Os componentes só usam `var(--...)`: nenhum hex, px solto de cor ou fonte fora deste ficheiro.** O espaçamento usa a escala `--space-*`.

## Princípios
1. Âncora escura (Tinta `#263028`) em cada ecrã: cabeçalho escuro, texto em Tinta no modo claro.
2. Cyan `#18A8C9` só em interação (botões primários, ligações, foco, filete). Nunca fundo de painel.
3. Um ponto focal por ecrã. No Dashboard é o kill switch.
4. Sem gradientes azul/roxo, sem sombras pesadas, sem falso-3D.
5. Texto da interface em PT-PT, direto, com "tu" só onde há instrução.

## Cores (modo claro / modo escuro)
| Token | Claro | Escuro | Uso |
|---|---|---|---|
| `--c-ink` | `#263028` | `#263028` | âncora: cabeçalho, texto principal no claro |
| `--c-bg` | `#F6F8F4` | `#21271F` | fundo da página |
| `--c-surface` | `#FFFFFF` | `#2B322A` | cartões, linhas |
| `--c-line` | `#E3E7DF` | `#3A4339` | filetes e contornos |
| `--c-text` | `#263028` | `#F2F5F0` | texto |
| `--c-muted` | `#5A645B` | `#A9B3A9` | texto secundário (escurecido para cumprir contraste 4.5:1) |
| `--c-brand` | `#2CCB87` | `#2CCB87` | verde de destaque: estado "a executar", interruptor ligado |
| `--c-brand-deep` | `#0FAF72` | `#0FAF72` | ênfase |
| `--c-action` | `#18A8C9` | `#18A8C9` | fundo de botão primário (texto em Tinta, contraste 5.4:1) |
| `--c-action-ink` | `#0B7F9B` | `#4CC3DE` | ligações e anel de foco (contraste >= 4.5:1 no fundo respetivo) |
| `--c-on-action` | `#263028` | `#263028` | texto sobre `--c-action` |
| `--c-ok-fg` / `--c-ok-bg` | `#0A6B45` / `#E3F6EC` | `#6FE0AE` / `#1E3A2D` | sucesso |
| `--c-warn-fg` / `--c-warn-bg` | `#7A4F00` / `#FFF1D0` | `#F2C46B` / `#3F3418` | atraso, pausa, aviso |
| `--c-danger-fg` / `--c-danger-bg` | `#A8231B` / `#FCE9E7` | `#FF9B93` / `#4A2421` | falha, kill switch |
| `--c-danger-solid` / `--c-on-danger` | `#B3261E` / `#FFFFFF` | `#D9453B` / `#FFFFFF` | botão destrutivo (ligar kill switch) |
| `--c-header-bg` / `--c-header-fg` | `#263028` / `#F2F5F0` | `#181D17` / `#F2F5F0` | cabeçalho |

As cores semânticas (sucesso, aviso, erro) foram derivadas do verde e verificadas para contraste de texto. Nunca se usa só a cor: cada estado tem sempre texto (e ícone onde couber).

## Tipografia
| Token | Valor | Uso |
|---|---|---|
| `--font-display` | `Archivo, "Segoe UI", system-ui, sans-serif` | títulos e números grandes (Archivo se estiver instalada, senão sistema) |
| `--font-body` | `"Instrument Sans", "Segoe UI", system-ui, sans-serif` | corpo (ficheiro incluído, OFL) |
| `--font-label` | `"IBM Plex Sans Condensed", "Arial Narrow", sans-serif` | rótulos, eyebrows, botões; SemiBold, MAIÚSCULAS com tracking (ficheiro incluído, OFL) |
| `--fs-xs` `--fs-sm` `--fs-md` `--fs-lg` `--fs-xl` `--fs-2xl` | 0.75 / 0.875 / 1 / 1.25 / 1.75 / 2.5 rem | escala |
| `--lh-tight` / `--lh-body` | 1.1 / 1.5 | altura de linha |
| `--tracking-label` | 0.08em | rótulos |

Nunca corpo em fonte de título, nunca título em fonte de rótulo.

## Espaçamento, forma, movimento
- `--space-1..8`: 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4 rem.
- `--radius-sm` 6px, `--radius-md` 12px, `--radius-pill` 999px.
- `--shadow-card`: `0 1px 0 var(--c-line)` (filete, não sombra); `--shadow-pop` só para `<dialog>`.
- `--focus-ring`: 3px sólido `--c-action-ink`, offset 2px. Visível em todos os controlos.
- `--touch`: 44px, alvo mínimo de toque.
- `--dur`: 150ms. Com `prefers-reduced-motion: reduce` não há transições.
- Largura de conteúdo: `--w-content` 72rem. Ponto de quebra móvel: 40rem.

## Estados de interface
Cada lista/painel trata: a carregar (esqueleto com texto "A carregar…" para leitores de ecrã), vazio (frase e o que fazer), erro (mensagem + botão "Tentar de novo"; os dados antigos ficam visíveis se existirem, com aviso "Sem ligação, a mostrar dados antigos").

## Acessibilidade
- `lang="pt-PT"`, um `<h1>` por ecrã, `<main>` com ligação "Saltar para o conteúdo".
- Todos os campos têm `<label>`; erros de formulário em `role="alert"`; resultados de ações em `role="status"`.
- Interruptores são `<button role="switch" aria-checked>` com nome acessível "Ativa: <nome>".
- Diálogos usam `<dialog>` nativo (foco preso, Esc fecha, foco volta ao botão).
- Polling de 5 s não rouba o foco nem remonta listas (chaves estáveis).

## Símbolo
Símbolo simples original (engrenagem estilizada) em `ui/public/brand/symbol.svg` e `ui/public/favicon.svg`, altura mínima 16px; sobre o cabeçalho escuro o verde mantém contraste.
