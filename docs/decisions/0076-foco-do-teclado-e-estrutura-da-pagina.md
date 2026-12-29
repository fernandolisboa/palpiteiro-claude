# ADR 0076 — O foco do teclado nunca se perde, e toda página tem estrutura

## Status

Accepted (2026-12-29). Issue #705, da revisão geral pedida pelo Fernando (achados 16, 17 e 31).

## Contexto

Quem usa o app por teclado ou leitor de tela perdia o lugar em quase toda ação: começar e terminar uma análise, ligar uma flag, remover uma aposta, atualizar o placar. O foco caía no `<body>` e o próximo Tab recomeçava do topo da página. As causas eram duas:

- `disabled={pending}` no botão que a pessoa acabou de apertar. O navegador tira o foco de botão desligado.
- O elemento focado sai da tela. O botão vira progresso, a linha some, o form é remontado com o valor novo.

Além disso, nenhuma tela logada tinha `<main>`, várias não tinham títulos de seção, e o admin inteiro tinha o mesmo título na aba.

## Decisão

### 1. Botão ocupado usa `pending`, não `disabled`

`<Button pending={…}>` (ou `pendingProps()` num `<button>` cru) põe `aria-disabled`, barra o clique e o envio do form, e mantém o foco. A aparência é a de antes. `disabled` fica para o que está mesmo indisponível.

### 2. Um guardião de foco no layout raiz

`lib/client/focus-keeper.ts`, instalado uma vez. Quando o elemento focado sai do documento e ninguém focou outra coisa, o foco vai, nesta ordem, para:

1. o mesmo controle remontado na mesma posição;
2. a marca da região: o primeiro `data-focus-fallback` visível dentro do `data-focus-scope` mais próximo;
3. o controle vizinho (nunca um campo de texto, que abriria o teclado do celular) ou o contêiner que sobrou;
4. o `<main>`, se a página mudou.

Ele não rola a página, não mostra o anel para quem clicou com o mouse e não age se a pessoa já tinha saído do controle.

### 3. Estrutura

- Um `<main id="conteudo">` por página, com o link "Pular para o conteúdo" como primeiro Tab. O `<main>` não tem `tabIndex` fixo: com ele, clicar num texto focaria a página inteira e o próximo Tab recomeçaria do topo. O guardião e o link põem o `tabIndex` só enquanto o foco está ali.
- Um `<h1>` por página e `<h2>`/`<h3>` nas seções.
- Resultado que chega depois é anunciado por uma região viva que já estava montada: região que nasce junto com o texto não é lida.

`__tests__/a11y-coverage.test.ts` trava o que dá para travar por leitura do código.

## Alternativas

- **`ref.focus()` em cada componente.** É o jeito mais explícito, mas são mais de 20 lugares, e cada botão novo voltaria a ter o bug. O guardião cobre o caso comum sem código, e a marca resolve o caso em que o destino importa.
- **Esconder em vez de desmontar.** Manteria o foco, mas exigiria redesenhar o HERO e a lista em torno disso.

## Consequências

- Tela nova que troca um bloco por outro (form por resultado, por exemplo) marca a região com `data-focus-scope` e o título do resultado com `tabIndex={-1} data-focus-fallback`. Sem marca, o guardião ainda acha o vizinho.
- O guardião observa o DOM inteiro, mas o callback só confere se o último elemento focado continua no documento.
