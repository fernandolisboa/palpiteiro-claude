# ADR 0041 — Camada de julgamentos JEV (TypeSafe) entre o modelo estatístico e o gate de edge: o código decide, o JEV ajusta, o LLM narra

## Status

Proposed (2026-09-24). Issue #501. Revisado no mesmo dia: a implementação não espera o backtest (pedido do Fernando).

O desenho foi escolhido pelo Fernando entre três opções:

| Opção | Resultado |
| --- | --- |
| **Código + JEV** | **Escolhida** |
| JEV direto | Rejeitada (Alternativa 1) |
| Deixar o backtest escolher | Rejeitada |

Este ADR pede um provider de IA novo, a TypeSafe, e por isso precisa de ADR (CLAUDE.md, "O que NÃO fazer"). Ele também tira do LLM a autoria da probabilidade que vira aposta.

**Depende de:**
- **ADR 0039 (Fase C).** Dixon-Coles como fonte de λ, mais o backtest em temporadas passadas. A thread da Fase C é dona do loader/runner compartilhado em `lib/backtest/` + `scripts/backtest/`.
- **ADR 0037.** Camada Poisson.
- **ADR 0038.** Gate de edge.

**Não toca:**
- o firewall da manchete nem o registro Palpite (ADR 0028);
- o grade-my-bet (ADRs 0034/0036).

> **Escopo:** decisão de arquitetura, plano de implementação e plano de validação. Este PR só traz o ADR. A implementação entra em PRs separados, **atrás do flag `analysis_engine`** (Decisão 5), que começa em `llm`. O backtest (Decisão 7) roda em paralelo e **não bloqueia** a implementação: ele calibra os pesos e informa quando virar o flag. Virar o flag é decisão do Fernando.

## Contexto

### Pipeline atual

Cada mercado é um `predict()` (`lib/ai/predict.ts`) com Sonnet 4.5 a temperatura 0.3 e tool forçada. O LLM devolve cinco campos:

- `recommendation`;
- `confidence_pct`, ou a distribuição completa em 1X2 (`prob_home/draw/away`);
- `rationale` em PT-BR;
- `key_factors`;
- `minimum_odd`.

O caminho até a aposta:

1. `cartridge.selectionProbs(output)` (`predict.ts:947`) transforma a saída do LLM na **probabilidade do modelo**.
2. Essa probabilidade menos a implícita de-vigada dá o **edge** (`:961-1000`).
3. O edge passa pelo gate (ADR 0038) e vai pro staking (`staking.ts:34-42`).

O Poisson (`lib/quant/scoreline-model.ts`, `computeMatchLambdas` em `lib/providers/sports-data/match-lambdas.ts:61`) só entra como **fato no prompt** do over/under (ADR 0037). O número que vira aposta é o do LLM.

### Problemas

1. **Não-reprodutibilidade.** O mesmo jogo, com os mesmos dados, pode sair com probabilidades e lados diferentes entre chamadas. A decisão que gera Yield não é auditável como função dos insumos.
2. **Aritmética delegada ao LLM.** Probabilidade de gol é matemática. Hoje o código já tem a matemática, mas o LLM "ancora" nela e reescreve o número.
3. **Custo e latência lineares em mercados.**
   - Cada análise custa ~US$ 0,0169 por mercado: ~3.368 tokens de input e ~449 de output (`docs/discovery/perf-cost-scaling.md:27-35`).
   - O best bet roda até 6 `predict()` **em série** (`lib/ai/best-bet.ts:75-88`).
   - O gate rebaixa pra pass **depois** da chamada paga.
4. **Validação impossível ao vivo.** O Fernando é praticamente o único usuário. O gate de 150 apostas liquidadas da Fase C não chega em prazo útil. Por isso a validação migra pra backtest, como no ADR 0039.

### O que é o JEV

O JEV é o `jev-1.13`, modelo "System One" da TypeSafe. Fonte: `docs.typesafe.ai`, lida em 2026-09-24.

- **Entrada e saída.** Recebe um `state` (texto/JSON) e perguntas tipadas, e devolve respostas estruturadas:
  - `choice`: opção de uma lista, com probabilidade por opção;
  - `score`: nota numa rubrica;
  - `noul`: um valor 0–1 de a afirmação ser verdadeira;
  - cada resposta vem com `confidence`.
- **Treino.** É treinado por RLCD para dar **probabilidades calibradas em julgamentos**, e é "self-consistent": o mesmo input dá praticamente a mesma saída.
- **Preço e limites.**
  - US$ 0,042 por **milhão** de tokens de input; o output é grátis.
  - ~100 ms por chamada.
  - Contexto de 64k.
  - 1.200 req/min, "ajustando dinamicamente".
- **Não gera texto.**
- **Fraquezas declaradas** (página "Jev 1.13 jaggedness"):
  - números ("keep the arithmetic in code");
  - comparação de datas;
  - estado grande com ruído;
  - leitura literal;
  - inglês é a língua primária.

A doc recomenda exatamente a divisão deste ADR: **código no controle, o modelo só onde há julgamento sobre dado não estruturado.**

## Decisão

### 1. Três papéis, uma direção de dados

O pipeline passa a ser:

```
dados (fixture, forma, tabela, desfalques, calendário)
  → [código] features + buckets semânticos
  → [JEV]    julgamentos qualitativos (nouls/choices), 1 chamada por jogo
  → [código] λ_base (Poisson hoje / Dixon-Coles com o ADR 0039) × ajustes limitados = λ_adj
  → [código] matriz de placar → P(seleção) em TODOS os mercados partition do jogo
  → [código] edge vs implícita de-vigada (ADR 0018) → gate (ADR 0038) → staking
  → [LLM]    racional + key_factors da decisão JÁ TOMADA (não pode mudá-la)
```

- **O número que vira aposta é sempre do código.** O JEV nunca emite probabilidade de resultado. Ele emite a probabilidade de um *fato qualitativo* ser verdade, e o código converte isso em ajuste de λ.
- **Uma chamada JEV por jogo, não por mercado.** Todos os mercados partition (1X2, over/under em todas as linhas, BTTS, dupla chance) saem da **mesma** matriz ajustada. Isso é coerente com o ADR 0036 §4.
- **Scorer/assist ficam fora** e seguem no caminho atual. São `independent_binary`, sem matriz.

### 2. Contrato das perguntas JEV: `jev_judgments_v1`

O conjunto de perguntas é fixo e versionado como um prompt: bump de versão e commit `prompt:` (ADR 0017). Vive em `lib/ai/judgments/`.

**Regras do `state`** (obedecem à jaggedness):

- **Em inglês**, só com os campos que as perguntas usam.
- **Buckets nomeados em vez de números.** O código converte os números antes de enviar, por exemplo:
  - dias de descanso → `"short rest (<72h)"`;
  - posição na tabela → `"relegation zone"`, `"title race"`, `"safe mid-table"`;
  - rodada → `"final 5 rounds"`.
- **Datas** são comparadas no código, nunca pelo JEV.
- **Desfalques vão por papel, sem nome de jogador.** Exemplos: `"starting striker, team top scorer"`, `"first-choice goalkeeper"`. O papel é derivado no código dos dados do provider de desfalques (`lib/providers/absences/`, ADR 0026). Motivo: minimização (§ LGPD) e menos distrator.

**Perguntas v1** (todas noul, uma por time quando aplicável):

| Chave | Pergunta (literal, sem negação) | Efeito no código |
| --- | --- | --- |
| `attack_weakened_{home,away}` | "The absences listed for this team remove a first-choice attacking player who is central to how the team scores." | ↓ λ do próprio time |
| `defense_weakened_{home,away}` | "The absences listed for this team remove a first-choice defender or the first-choice goalkeeper." | ↑ λ do adversário |
| `rotation_risk_{home,away}` | "Given the fixture context, this team is likely to field a rotated or weakened lineup in this match." | ↓ λ do próprio time |
| `high_stakes_{home,away}` | "Given the league situation described, this match has high stakes for this team (title, qualification or relegation)." | ↑ λ do próprio time (leve) |

Cada noul carrega `criteria` com os casos de borda escritos, como pede a jaggedness #1.

### 3. Conversão em ajuste: limitada, monotônica, no código

- **Cada fator k** vira um multiplicador **unilateral** de λ: `m_k = 1 + w_k · max(0, noul_k − 0.5) · 2`. A saída fica entre 1 e `1 + w_k`, e `w_k` carrega o sinal da coluna "Efeito" da tabela.
  - Só o "sim" move λ. Um noul ≤ 0.5 ("não há desfalque", "não há rotação") deixa o multiplicador em 1.
  - Motivo, visto na implementação (#510): a forma simétrica `(noul − 0.5) · 2` fazia a resposta típica "não" de um jogo sem desfalques subir λ em ~1,5%. Isso é um viés sistemático, não informação.
- **Clamp por time:** `Π m_k ∈ [0.85, 1.15]`. O JEV **nunca** move um λ mais de ±15%. Com os pesos v1, o pior caso fica em [0,893; 1,092], então o clamp é uma guarda pra quando os pesos forem retunados.
- **Pesos iniciais:** `|w_k| ∈ {0.06 ataque, 0.06 defesa, 0.05 rotação, 0.03 motivação}`.
  - São priors conservadores, ajustados no backtest (Decisão 7).
  - Os pesos são **código versionado** (`judgment_weights_v1`), nunca aprendidos em runtime.
- **Sem gating por confidence.** A API não devolve `confidence` pra noul, e a distância de 0.5 já mede a força do sinal. O `confidence` fica só no log, caso a API passe a mandar.
- **Fail-open para o estatístico puro.** Se o JEV falhar (erro, timeout de 3 s, 429 ou chave ausente), o fluxo segue com λ_base. O campo `judgmentsApplied=false` é persistido. O JEV nunca bloqueia uma análise.

### 4. O LLM vira narrador: cartucho `narrator_v1`

- **Input do LLM:** a decisão já tomada. Isso inclui mercado, seleção, probabilidade do modelo, implícita, edge, stake ou pass, os julgamentos JEV aplicados (em PT-BR, como fatores) e os mesmos dados de contexto de hoje.
- **Output:** só `rationale` e `key_factors`, com validação Zod `.strict()`.
  - Não há campo de probabilidade nem de lado.
  - O LLM **não tem como** alterar a decisão.
  - Um `fidelity check` em código rejeita um racional que cite um número diferente do persistido, no mesmo espírito de `lib/ai/palpites/fidelity-validator.ts`.
- **Uma chamada narradora por análise**, não por mercado candidato.
  - No best bet, o código avalia todos os mercados de graça e o LLM narra só o escolhido. O fan-out cai de até 6 chamadas pagas pra 1.
  - Isso **resolve o #492 por construção**: um slot de rate-limit por mercado deixa de fazer sentido.
  - **Implementado (#512):** `runCodeJevFanOut` (`lib/ai/best-bet.ts`) decide cada mercado code_jev via `predictForBestBet` (decisão gateada, narração adiada) e narra só o card do topo do painel (mesma ordenação `sortBestBetEntries`, modo "edge"). Os demais persistem com o racional templado (`judgments.narration = "best_bet_template"`), com `aiCallId` apontando pra row de ai_calls da narração do run (custo zero no card e no detalhe da predição). λ e julgamentos JEV ficam fixados no 1º mercado do run (memo por matchId): exatamente 1 chamada JEV e 1 matriz por run. Rate-limit: 1 slot pelo grupo code_jev + 1 por mercado fora dele (placar exato, scorer, assist); uma chamada paga extra do grupo (λ indisponível → caminho LLM) pede o próprio slot antes do gasto.
- **Modelo:** começa em Sonnet 4.5. O Haiku 4.5 (~3× mais barato) é candidato, decidido por uma comparação cega de 30 racionais, sem ADR novo. Trocar o modelo do narrador não altera a decisão.
- **Pass gateado.** Continua com `GATED_PASS_RATIONALE` (ADR 0038). Um pass autorado pelo código ganha racional narrado do "por que não há valor".

### 5. Fronteiras de código

- **Cliente HTTP:** `lib/ai/providers/typesafe/`, via `@typesafe-ai/sdk` ou fetch direto.
  - É **o único** lugar que fala com `api.typesafe.ai`.
  - Chave em `TYPESAFE_API_KEY`.
  - Modelo **pinado** em `jev-1.13.0`, nunca `jev-latest`: o alias move e muda as respostas (doc "Models"). O upgrade é um bump deliberado, seguido de re-backtest (pin e critério trocados na emenda de 2026-12-22).
- **Seam próprio, estreito:** `JudgmentProvider = { hasKey(): boolean; judge(state, questions): Promise<JudgmentResult> }`.
  - **Não** é o `AIProvider` do ADR 0027, porque esse pressupõe LLM com tool calling e texto.
  - Segue o precedente do seam estreito de desfalques (ADR 0026).
- **Porta de entrada única:** só `lib/ai/predict.ts` chama `judge()`, e loga em `ai_calls`:
  - `provider='typesafe'`;
  - `promptVersion='jev_judgments_v1'`;
  - tokens de input, output 0;
  - `costUsd` pela tabela de preço do registry.

  A invariante "toda chamada de IA passa por `predict.ts` e loga" continua valendo (CLAUDE.md).
- **Flag de motor:** `analysis_engine ∈ {llm, code_jev}` é uma coluna aditiva em `ai_config`, ao lado de `enableClvCapture`, lida e gravada por `lib/db/queries/ai-config.ts`. Começa em `llm` e é **editável na tela de admin**, sem env var e sem deploy: é o padrão pedido pelo Fernando pra chaves desse tipo.
  - `modelVersion` e `promptVersion` das predições passam a carregar o motor. Exemplo: `engine=code_jev;lambda=poisson_v1;judg=jev_judgments_v1;w=v1;narr=narrator_v1`.
  - Com isso, a calibração e o Yield segmentam por motor.
  - **Implementado (#511):** no `code_jev`, `promptVersion` = `narrator_v1` (a versão do cartucho que escreveu o texto), e o motor e o mercado vivem em `modelVersion` (ex.: `claude-sonnet-4-5-20250929;engine=code_jev;lambda=heuristic;judg=jev_judgments_v1;w=judgment_weights_v1`) + `marketKey`; a calibração segmenta pela tag `engine=` do `modelVersion`.

### 6. Persistência

- As tabelas `predictions` e `prediction_selection_odds` não mudam de forma.
  - `modelProbPct` passa a ser o número do código.
  - `confidencePct` = P(seleção recomendada).
- Uma coluna `judgments jsonb` nullable em `predictions` guarda:
  - os nouls e as confidences recebidos;
  - os multiplicadores aplicados;
  - λ_base e λ_adj;
  - `judgmentsApplied`.

  A decisão fica **recomputável** a partir do registro. Isso ecoa a Decisão 4 do ADR 0038 e é a garantia de auditabilidade que motivou a mudança.
- Nunca mutar predições passadas. O motor novo só afeta análises novas.

### 7. Validação: backtest em paralelo à implementação

**Setup**

- Loader e runner compartilhados com o ADR 0039, com estratégias plugáveis `(match, features) => { p1x2?, pOver25? }`.
- **Odds de fechamento:** snapshot versionado de `football-data.co.uk/new/BRA.csv`.
  - Contém 1X2 de 2012 a 2026, com 277 jogos de 2026 até 20/09.
  - A PSC (Pinnacle) tem prioridade; o fallback é AvgC, porque a PSC está vazia em 2026.
  - O CSV **não tem over/under**. O `pOver25` é avaliado só por log-loss contra o resultado, sem CLV.

**Estratégias comparadas, nos mesmos jogos**

| Estratégia | Descrição |
| --- | --- |
| **S0 mercado** | Implícita de-vigada de fechamento |
| **S1 estatístico** | λ_base: Poisson hoje e DC quando existir |
| **S2 código+JEV** | λ_adj deste ADR |
| **S3 LLM atual** | Cartucho `match_result` de hoje, amostra de ≤ 120 jogos (~US$ 2) |

**Janela e vazamento**

- **Só temporada 2026**, depois do corte de treino do Sonnet 4.5, para não medir memória do placar.
- O JEV julga desfalque e contexto, não o resultado. O risco de vazamento dele é menor, mas a janela é a mesma.

**Insumos históricos**

- Desfalques históricos por fixture vêm da API-Football (`/injuries?fixture=`), em cache local do run. O consumo de quota é checado antes do run.
- Rotação e motivação saem do calendário e da tabela point-in-time, derivados do próprio loader.

**Leituras que o backtest entrega**

Não são portões de merge. São os números mostrados pro Fernando antes e depois de virar o flag, e o insumo pra ajustar os pesos da Decisão 3:

1. **S2 vs S1:** diferença de log-loss 1X2, com IC 95% por bootstrap. Se o JEV não melhorar o estatístico, os pesos tendem a zero, e o motor passa a funcionar como `code` puro sem mudança de arquitetura.
2. **S2 vs S3:** log-loss de S2 contra o LLM atual, na mesma amostra. Mostra quanto se ganha ou se perde em qualidade ao trocar.
3. **CLV:** CLV médio das apostas que S2 **autoraria** (edge ≥ piso contra a odd de abertura, ou AvgC quando não houver abertura).
4. **Estabilidade:** variação de P(seleção) ao rodar S2 duas vezes no mesmo jogo. O esperado é ≤ 0,5pp. Isso mede a consistência alegada do JEV.

**Custo estimado do backtest:** JEV em ~277 jogos a ~2k tokens dá < US$ 0,05; S3 fica em ~US$ 2; a API-Football entra dentro da quota.

### 8. Rollout (PRs pequenos, tudo atrás do flag)

1. Cliente TypeSafe, módulo `lib/ai/judgments/` e pesos, com testes unitários da conversão e do clamp.
2. Motor `code_jev` atrás do flag, com o cartucho `narrator_v1` e a coluna `judgments`.
3. Best bet no motor novo: avaliação em código de todos os mercados e 1 narração.
4. `/admin/calibration` segmentado por motor.
5. Virar o flag. É decisão do Fernando e pode acontecer a qualquer momento depois do passo 2. Voltar é trocar o flag, sem deploy.

## Consequências

**Ganhos esperados** (estimativas; o backtest confirma a qualidade):

| Aspecto | Hoje | Motor `code_jev` |
| --- | --- | --- |
| Reprodutibilidade | Varia entre chamadas | Mesma entrada ⇒ mesma decisão, a menos de ~0,5pp do JEV |
| Custo por análise simples | ~US$ 0,017 | ~US$ 0,0001 (JEV) + narrador (~US$ 0,006–0,017 conforme Haiku ou Sonnet) |
| Custo do best bet | até ~US$ 0,10 | ≤ ~US$ 0,017 |
| Latência do best bet | até 6 chamadas LLM em série | ~100 ms (JEV) + 1 chamada LLM |
| Explicabilidade | O racional reflete o que o LLM "pensou" | O racional explica um número auditável, e os julgamentos JEV aparecem como fatores nomeados |

**Custos e riscos:**

- **Provider novo.**
  - Os limites da TypeSafe estão "ajustando dinamicamente".
  - O fail-open (Decisão 3) é obrigatório, não opcional.
  - O billing é pré-requisito, e a chave vai no Vercel e no ambiente de dev.
- **Teto de qualidade.**
  - O motor fica limitado ao estatístico + ajustes de ±15%.
  - O LLM hoje pode "ver" coisas fora do modelo. O backtest (leitura 2) mostra quanto isso vale.
- **Pesos são um modelo.** Precisam de re-backtest a cada bump do λ_base; no bump do JEV vale a emenda de 2026-12-22.
- **Cobertura de mercados.** O motor novo só cobre mercados partition derivados de placar. Os caminhos atuais de scorer/assist, cartões (ADR 0033) e palpite não mudam.

## Relação com a Fase C (ADR 0039)

- O JEV fica **entre** o λ estatístico e o gate, e é agnóstico à fonte de λ.
  - Com Poisson heurístico, funciona hoje.
  - Com Dixon-Coles, herda a melhoria sem mudança.
- Kelly fracionário (rec. 7) consome `modelProbPct`. No motor `code_jev`, esse valor é o número do código, o que é mais adequado pra Kelly que o `confidence_pct` do LLM.
- O gate de dados da Fase C (≥150 apostas liquidadas) não se aplica a este ADR. A validação dele é o backtest da Decisão 7, que roda em paralelo. Os mesmos dados e o mesmo loader servem aos dois ADRs.

## Revisão legal (LGPD, Lei 13.709/2018; Lei 14.790/2023)

- **Dados pessoais no state do JEV:** nenhum.
  - Desfalques vão por **papel** ("starting striker"), sem nome de atleta.
  - Informação de lesão de pessoa identificada seria **dado sensível** referente à saúde (art. 5º, II), e o tratamento dela exigiria base do art. 11.
  - Enviar só o papel cumpre a minimização (art. 6º, III) e afasta o art. 11.
  - Sem dado pessoal, a transferência internacional pra TypeSafe (EUA, arts. 33–36) não se aplica.
- **Achado colateral, fora do escopo deste ADR:** o fluxo atual já envia **nomes de atletas lesionados** ao LLM (Anthropic) no prompt de `predict()`.
  - Aqui cabe o art. 7º, §4º: os dados foram tornados manifestamente públicos pelos clubes e pela imprensa. A finalidade é análise esportiva, e o registro não fica associado ao atleta.
  - Ainda assim, o narrador (Decisão 4) deve receber papéis, não nomes, quando isso não empobrecer o racional.
  - Isso fica registrado como item pra issue de implementação 2.
- **Lei 14.790/2023:** o enquadramento do Palpiteiro como ferramenta de análise, sem vínculo a operador (ADRs de compliance e PR #500), não muda. Trocar o motor de decisão não cria intermediação de aposta.
- **Termos e privacidade:** sem dado pessoal enviado à TypeSafe, a TypeSafe não entra como suboperador na política de privacidade. Se um dia o state incluir texto de usuário, isso passa a exigir atualização da `/privacidade`.

## Alternativas consideradas

1. **JEV direto, com probabilidade de resultado.** Seria um `choice` home/draw/away sobre as estatísticas. **Rejeitada.**
   - Contraria a própria doc do JEV (números e aritmética no código).
   - A calibração RLCD é de julgamentos, não de previsão de evento esportivo.
   - Não há como limitar o dano de um erro.
2. **JEV substituindo o LLM por completo.** **Rejeitada.** Não gera o racional, que é central na UI (`components/analysis-result.tsx`) e é input verbatim da síntese do palpite (ADRs 0030/0031).
3. **JEV só em shadow ao lado do motor atual, sem backtest.** **Rejeitada.** Com um único usuário, o volume nunca dá leitura.
4. **Motor `code` puro, sem JEV.** **Não descartado.** É o que o motor vira, na prática, se o backtest zerar os pesos (leitura 1).
5. **Blend `w·P_estatístico + (1−w)·P_LLM`.** Mantém a não-reprodutibilidade e o custo por mercado. O ADR 0037 (Decisão 4) já o adiou.

## Adendo (2026-10-22, #617): `jev_judgments_v2`, insumos que faltavam

As perguntas da Decisão 2 já citavam o próximo jogo, o artilheiro e a situação na tabela, mas o state chegava sem eles. A v2 só completa o state; os pesos seguem `judgment_weights_v1`. Plano: `docs/plans/PLAN-617.md`.

- **Calendário.** Próximos jogos de cada time em qualquer competição (`/fixtures?team&next=5`, API-Football). `next_match` passa a sair preenchido, com a competição e, quando o round indica, `knockout` ou `group stage` entre parênteses. O jogo anterior passa a considerar também um jogo ainda não disputado antes deste (o de meio de semana), não só a forma encerrada. O próprio jogo é reconhecido pelos dois times numa janela de ±36 h.
- **Artilheiro.** `/players/topscorers` da liga nacional, só quando algum lado tem desfalque: o tag "team top scorer" passa a sair. O nome serve só pro cruzamento em `state.ts`; o state continua só com papéis.
- **Zonas.** Premier League e La Liga entram em `LEAGUE_TABLE_CONFIG` (38 rodadas, 4 vagas de Champions como piso, 3 rebaixados). Isso também torna "peso do jogo" verificável nessas ligas (ADR 0055).
- **Falha.** Fail-open nas duas pontas: falhou, o campo fica `unknown` e o JEV roda (o reuso é pelo `stateHash` exato). Na análise interativa os próximos jogos saem antes das outras buscas, pra pegar as primeiras vagas do cliente da API-Football (8 req/min por instância), e cada busca nova tem prazo de 8 s. O cron não tem prazo.
- **Custo.** +2 req de API-Football por jogo (próximos jogos) e +1 por liga quando há desfalque (artilheiros), cache por instância. Zero The Odds API, zero LLM.
- **Segmentação.** A tag `judg=` do `modelVersion` vira `jev_judgments_v2`: calibração e Yield por motor recomeçam um segmento novo em n=0. Bases do modelo com respostas v1 vão pro começo da fila do cron.

## Adendo (2026-10-22, #619): `jev_judgments_v3`, escalação confirmada

O predict e o cron da base já buscavam a escalação deste jogo, mas ela só servia de fallback pro papel do desfalcado (e errava: em dúvida no banco virava "rotation midfielder"). Time que poupa seis titulares saía igual a time que repete o XI. A v3 põe a escalação no state; os pesos seguem `judgment_weights_v1`. Plano: `docs/plans/PLAN-619.md` (PR A; a reconferência perto do apito é o PR B).

- **Titular habitual.** É o titular no **XI de referência**: o jogo mais recente da forma na mesma competição (`competition.league`), até 45 dias antes do kickoff, preferindo um não congestionado (sem outro jogo do time nem este a < 72 h dele); senão o mais recente. Com um XI só, um jogo poupado antes da Champions viraria referência e o time completo de hoje sairia "5+ mudanças".
- **State.** Cada time ganha `lineup` (`not announced`, `announced, changes unknown` ou `announced, 0 to 2 / 3 to 4 / 5 or more voluntary changes from the usual starting lineup`) e `starters_left_out` (papéis, ex. `starting forward (on the bench)`, `first-choice goalkeeper (not in the squad)`, ordenados GK, DEF, MID, FWD). Conta só mudança **voluntária**: titular habitual fora do XI de hoje e fora de `absences` (lesão e suspensão já pesam em `attack_weakened`/`defense_weakened`; contar de novo em `rotation_risk` puniria duas vezes o mesmo λ).
- **Diff só por id.** As mudanças só são contadas quando o XI de referência tem 11 titulares com id do jogador do mesmo provider (`api-football:<id>`) e o de hoje tem 11 titulares sem id de outro provider nem repetido (titular sem id, um estreante, conta como mudança); senão, "changes unknown". O fallback football-data.org grafa nomes diferente e daria "5+" falso. O cruzamento desfalcado ↔ XI também vai por id quando os dois lados têm (o `/injuries` grafa o nome curto) e cai no nome normalizado senão, dentro de `state.ts`.
- **Desfalques.** O papel do desfalcado deixa de vir da escalação deste jogo (ordem: XI do jogo anterior → XI de referência → sem papel). Com o XI confirmado, desfalcado entre os titulares de hoje sai de `absences` (vai jogar); em dúvida no banco continua.
- **Perguntas.** `rotation_risk`: escalação anunciada decide (5+ forte, 3–4 moderada, goleiro titular fora também aponta; 0–2 nega, qualquer calendário); sem escalação ou com mudanças desconhecidas, o critério de calendário de antes. `attack_weakened` e `defense_weakened` leem `starters_left_out` (atacante; zagueiro ou goleiro titular) e passam a dizer que, com a escalação anunciada, quem segue em `absences` em dúvida não começa jogando e conta como lesionado. Atacante titular poupado sobe `rotation_risk` e `attack_weakened`, e os dois baixam o ataque do próprio time: aceito, porque rotação pesada mais centroavante no banco é uma queda real e maior, e o piso de 0,85 do multiplicador limita o total.
- **Busca e paridade.** O XI de referência só é buscado com a escalação deste jogo publicada (antes dela, zero request e o state é o da v2 mais `not announced`). Sem prazo, como a escalação anterior, e com memo por chamada compartilhado com ela: o mesmo jogo é buscado uma vez (até +4 req de API-Football por jogo: referências em datas diferentes custam a busca de jogos por data e a escalação de cada uma). Predict e cron da base passam pelo mesmo `prepareMatchJudgmentInput`, então o `stateHash` bate antes e depois da escalação. Por isso, na análise interativa depois da escalação, o predict pode esperar mais atrás do limite de 8 req/min do cliente: não há prazo, de propósito, pela paridade do `stateHash`. Falhou → "changes unknown" (fail-open). Todos os jogos candidatos a referência congestionados → também "changes unknown" (o calendário decide). Cron da base: `RUN_DEADLINE_MS` 180 → 150 s.
- **Gravação.** `predictions.judgments.lineup` (jsonb aditivo): status e, por lado, o bucket e quantos titulares ficaram fora por escolha. Sem nomes: nome de jogador continua sem sair de `state.ts`.
- **Segmentação.** A tag `judg=` vira `jev_judgments_v3`: calibração e Yield por motor recomeçam em n=0. Bases v2 vão pro começo da fila do cron; "Seu palpite" não reusa base v2 até o próximo run (≤ 6 h).

## Adendo (2026-10-23, #619): reconferência com a escalação

A maioria das análises sai horas antes da escalação, então o state v3 quase sempre entra como `not announced`. O PR B refaz essas análises perto do apito, só em código. Plano: `docs/plans/PLAN-619.md` (PR B).

- **Quando.** Cron `/api/cron/recheck-lineups` a cada 10 min (`5,15,…,55`). Candidata: a análise pré-jogo mais recente de cada (jogo, pessoa, mercado), `code_jev`, sem `userContext`, feita com a escalação ainda não anunciada, KO entre 5 e 75 min. Flag `enable_lineup_recheck` (admin, default ligada).
- **O que roda.** Um JEV por jogo (mesmo `resolveModelBaseJudgments` do predict e da base, então o reuso por `stateHash` vale) serve todos os pais do jogo. O λ base é o do **pai** (`judgments.lambda`), não um refit: o "antes → agora" isola a escalação. Escalação sem informação nova (mudanças desconhecidas dos dois lados, nenhum desfalcado entre os titulares e nenhum desfalcado "em dúvida" restante num lado anunciado) não chama o JEV nem grava row. JEV falhou → não grava (nunca DC puro rotulado "atualizado com a escalação").
- **Odds.** Só do banco: a captura mais recente da linha do pai com até 6 h; sem ela (ou se ela for mais velha que as que o pai usou, ou incompleta/incoerente), as odds congeladas do próprio pai. Zero The Odds API, zero LLM (racional em template, `narration: "lineup_recheck_template"`), fora do limite diário.
- **Gravação.** Row nova (imutável), com `judgments.recheck` (`kind`, `version: lineup_v1`, `of` = id do pai, origem e horário das odds, e o `before` do pai) e a tag `recheck=lineup_v1` no `modelVersion`. Guarda antes do insert: KO ainda não passou e nenhuma análise pré-jogo mais nova no mesmo balde. Fora do Yield, da closing line e do gate do Kelly (ADR 0020, adendo); na calibração, só no próprio segmento (tag), fora dos agregados.
- **LGPD.** Os fatores da escalação na tela só contam mudanças e papéis; nome de jogador continua sem sair de `state.ts`.

## Adendo (2026-11-21, #669): `narrator_v1.5`, todas as seleções e uma 2ª tentativa

Num 1X2 em produção (Palmeiras x Flamengo) o código decidiu o mandante pelo preço e a narração caiu no texto padrão. A causa provável: o texto citava a chance do favorito (o visitante), que não estava no bloco "Decisão", e a fidelidade reprovava. Plano: `docs/plans/PLAN-669.md`.

- **Seleções.** `NarratorDecision.selections` traz a chance do modelo e a implícita (sem margem) de cada seleção da linha decidida, dentro do bloco "Decisão", com a instrução de que a decisão compara chance e preço e não aponta o favorito, e sem verbos de aposta pras seleções que não são a decisão. A fidelidade passa a aceitar esses números; o edge das outras seleções não entra, e a checagem de lado não muda (citar o favorito ainda reprova se o texto disser que "o mercado aposta" nele).
- **2ª tentativa.** Reprovada pela nossa conferência (fora do formato: sem a tool ou Zod; ou fora dos números/lado: fidelidade), a narração é chamada de novo **uma** vez, com o motivo antes da última linha da mensagem. Não repete quando a IA não respondeu (erro, timeout, recusa do modelo), quando a resposta foi cortada no `max_tokens`, nem quando o prazo do run não comporta a 2ª chamada. System e tool não mudam (o prefixo cacheado do ADR 0071 é lido na 2ª). Vale também pro narrador ao vivo (`narrator_live_v1.1`).
- **Slot.** A 2ª tentativa **não** cobra slot de rate-limit: a falha é nossa, não do pedido. O slot da narração cobre as duas chamadas.
- **Auditoria.** Uma row de `ai_calls` por chamada, a 1ª gravada antes da 2ª (o custo pago não se perde se a função morrer no meio). A 2ª leva `retry: ` no `error_message` quando falha e `retryOf` (id da 1ª) no `output_payload`; a prediction aponta pra row final. O card da análise mostra o custo da row final; `/admin/ia/custos` soma as duas.
- **Custo.** Pior caso +1 narração por análise, só quando a 1ª é reprovada (≈ US$ 0,006–0,017, menos o prefixo cacheado).
- **Leitura das falhas.** `/admin/ia/falhas` lista as chamadas não-ok com o motivo, filtra por jogo e mostra a taxa por versão de prompt, sem payloads; o erro de prompts de texto livre do usuário vem anulado do banco (ADR 0046). A etapa do progresso diz se a IA não respondeu, veio fora do formato ou não bateu com os números.

## Emenda (2026-12-22): pin no Jev 1.16

O pin passa de `jev-1.13.0` pra `jev-1.16.0` (lançado em 2026-12-16). O contrato da API e o preço padrão (US$ 0,042 por 1M de tokens de input) são os mesmos, e o 1.16 é o primeiro com suporte garantido: no ar até pelo menos 2028-12-16. Fonte: [changelog](https://docs.typesafe.ai/changelog.md) e [modelos](https://docs.typesafe.ai/models.md) da TypeSafe.

**O que substitui o re-backtest.** A Decisão 5 pedia re-backtest a cada bump, mas o backtest implementado (football-data) não tem desfalque, escalação nem calendário, que é o que o JEV lê. O bump passa a exigir a comparação de `scripts/compare-judgment-models.ts`: 24 situações de time com o vocabulário real do `state`, gabarito tirado dos criteria, cada time em casa e fora. São cenários montados à mão: medem se o modelo segue as regras escritas, não se o palpite acerta mais.

| | Jev 1.13 | Jev 1.16 |
| --- | --- | --- |
| Acerto (limiar 0,5) | 189/190 | 190/190 |
| Brier | 0,0101 | 0,0010 |
| Diferença ao repetir o pedido (média / máxima) | 0,004 / 0,04 | 0,004 / 0,06 |
| Latência média | 118 ms | 122 ms |

**Efeito em λ.** As respostas do 1.16 ficam mais perto de 0 e de 1, então um "sim" pesa um pouco mais: o multiplicador muda 0,69 pp em média e 5,89 pp no pior caso (time com 5 ou mais mudanças na escalação). Os pesos (`judgment_weights_v1`), o limiar e o teto de ±15% não mudam. Julgamentos gravados no 1.13 não são reusados, porque o reuso filtra por modelo. A calibração por versão separa os dois pela tag `jev=` em `modelVersion` (linhas sem a tag são do 1.13).
