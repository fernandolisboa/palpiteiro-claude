# ADR 0075 — Todo palpite fecha: anulação automática e liquidação jogo a jogo

## Status

Accepted (2026-12-29). Issue #690, da revisão geral pedida pelo Fernando (achados 1, 3 e 29, mais o W.O.). Emenda as ADRs [0016](./0016-settlement-por-mercado.md), [0028](./0028-palpites-engajamento-separado-das-recomendacoes.md), [0033](./0033-cartoes-liquidaveis-tier3-via-extracao-web.md), [0036](./0036-aposta-livre-nl-scoreline-model-persistencia.md), [0054](./0054-bolao-entre-amigos.md) e [0074](./0074-crons-nao-acordam-o-postgres.md).

## Contexto

Três jeitos de uma aposta nunca fechar, ou fechar errado:

- **Pênaltis no placar.** No football-data.org v4, `score.fullTime` soma prorrogação **e disputa de pênaltis** ([documentação](https://docs.football-data.org/general/v4/overtime.html)). Um 1–1 decidido por 4–3 nos pênaltis virava 5–4 em `matches`, e o bolão premiava quem chutou 5–4.
- **Espera sem fim.** A liquidação só gravava acertou ou errou. Jogo cancelado, adiado para sempre, sem placar do intervalo ou sem quem marcou primeiro ficava "Em aberto" para sempre. O W.O. era pior: o 3–0 de tabela liquidava as apostas como se o jogo tivesse acontecido.
- **Rodada tudo ou nada.** O cron buscava o resultado de todos os jogos antes de gravar o primeiro. Com ~9 consultas por minuto no provider e jogos velhos acumulados na fila, a função estourava o tempo antes de liquidar qualquer coisa, e o acumulado só crescia. Rodava uma vez por dia, às 6h de Brasília.

## Decisão

### 1. O placar é o do jogo jogado

- `matches.home_score/away_score` = tempo normal + prorrogação, nunca pênaltis (`regularTime + extraTime`). Com a disputa sem essas partes, o placar fica nulo em vez de chutado, e o sync não apaga um placar bom já gravado.
- A liquidação de análise, palpite e aposta continua nos **90 minutos**. O bolão continua no placar com prorrogação (ADR 0054).
- Jogo que aconteceu e depois foi decidido no tribunal mantém o placar jogado em `matches`; o que ainda estava pendente nele é anulado.
- `matches.awarded` marca o W.O. (`AWARDED` no football-data.org, `AWD`/`WO` na API-Football). O 3–0 aparece na lista com o rótulo "W.O.", mas não alimenta zebra, chocolate, bolão nem o ajuste das forças dos times.

### 2. Anular com motivo

`void` passa a ser gravado também pelo cron, sempre com `void_reason`. A política inteira é uma função pura, `lib/settlement/void-policy.ts`:

| Motivo | Quando | Na tela |
|---|---|---|
| `walkover` | na hora | Anulada |
| `no_entry_odd` | na hora (só análise: sem a odd não há lucro a calcular) | Anulada |
| `cancelled` | 3 dias depois do horário do jogo | Anulada |
| `no_data` | 7 dias, com o jogo encerrado e faltando um dado; 30 se o provider dos eventos nem responde ou a própria linha é inválida | Não conferida |
| `no_result` | 60 dias se o provider responde e não tem resultado; 120 se ele nem responde | Não conferida |

- `no_data` e `no_result` exigem que o provider já tenha **respondido** pelo jogo em outro dia (`matches.result_answered_at`; `result_checked_at` só ordena o rodízio). Sem isso, a primeira rodada depois de uma pane anularia o acumulado inteiro com uma resposta só. A exceção é o prazo de 120 dias, que existe para o provider que não responde nunca.
- 60 dias é a mesma janela em que o sync ainda reconhece um jogo remarcado.
- "Anulada" (o jogo não valeu) e "Não conferida" (o app não achou o dado) são palavras diferentes porque são fatos diferentes. As duas ficam fora de acertos, saldo e Yield.
- Jogo interrompido no meio (`ABD`) conta como adiado, porque a liga pode mandar completar em outra data.
- Palpite compartilhado liquida mesmo depois de uma nova geração: o link público continua abrindo.
- Correção manual do admin limpa `void_reason`.
- Cartões em liga sem cobertura (ADR 0033) saem da fila e aparecem como "só por diversão", porque nunca vão liquidar.

### 3. Uma rodada anda jogo a jogo

`lib/settlement/by-match.ts`: consulta um jogo, liquida tudo que espera por ele (análise, palpite e aposta), grava, e só então passa ao próximo. Uma consulta por jogo, não três.

- Jogos das últimas 72 h primeiro, em toda rodada. Os antigos entram num rodízio de até 6 por rodada, cada um no máximo uma vez por dia.
- A rodada para sozinha aos 270 s (`maxDuration` 300). O que não coube fica para a próxima.
- 8 rodadas por dia (`5 0,2,4,9,15,18,20,22 * * *` UTC), concentradas no fim das rodadas da América do Sul e da Europa. Os crons sem portão somam 23 das 24 acordadas do banco que a ADR 0074 permite.

### 4. Bolão

W.O. não dá resultado automático: ninguém acertou nem errou. O dono pode lançar um placar combinado, que continua valendo mais que tudo.

## Consequências

- Resultado sai horas depois do jogo, não no dia seguinte.
- O sync regrava os placares da temporada atual sem os pênaltis, quando o provider manda as partes do placar (sem elas, o que está gravado fica). Um bolão já decidido por um placar errado pode mudar de ganhador, para o certo.
- O acumulado antigo fecha a partir do segundo dia, aos poucos, pelo rodízio. Liga cujo provider não responde (plano vencido) espera até 120 dias.
- Análise, palpite e aposta já liquidados não são recalculados: o que foi gravado continua como está.
- O CLV continua contando uma análise anulada que tem closing line: ele mede o preço de entrada, que existiu, e não o resultado.
- O orçamento de acordadas ficou com folga de uma. Cron novo sem portão exige rever a conta.
- Anulação errada em lote (pane do provider que passou pelas travas) se desfaz apagando as linhas: `DELETE FROM palpite_outcomes WHERE void_reason = 'no_result' AND override_by_user_id IS NULL` (idem `prediction_outcomes` e `bet_leg_outcomes`). A rodada seguinte tenta de novo.

## Alternativas descartadas

- **Status novo no enum de resultado** (`unchecked`): exigiria tratar um valor a mais em toda conta de Yield e calibração. `void` já fica fora delas; o motivo só muda a palavra na tela.
- **Liquidar o W.O. pelo 3–0**: é regra de casa de apostas em alguns mercados, mas aqui o palpite é sobre um jogo que não aconteceu.
- **Anular na primeira consulta sem resultado**: uma pane de um dia anularia apostas boas.
- **Cron de hora em hora**: 24 acordadas só dele, o orçamento inteiro.
