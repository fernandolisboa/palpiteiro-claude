import type { DashboardDetail } from "@/lib/db/queries/dashboard";
import type { ClosingSnapshot } from "@/lib/db/queries/clv-snapshots";
import type {
  BankrollPoint,
  DashboardKpis,
  DashboardRow,
  Graduation,
  MarketSegmentKpis,
  Rate,
  StakeBandYield,
} from "@/lib/dashboard/kpis";
import { numOrNull } from "@/lib/dashboard/kpis";
import { computeClv } from "@/lib/odds/clv";
import { getDescriptor } from "@/lib/odds/market-descriptor";
import {
  formatCostUsd,
  formatDecimal,
  formatEdge,
  formatEdgePoints,
  formatKickoffAbsolute,
  formatModelName,
  formatOdd,
  formatPct,
  formatStakeUnits,
  formatUnitsSigned,
  leagueToKey,
} from "@/lib/format";
import { displayMarketLabel, getDisplayPresentation } from "@/lib/view/markets/display";
import {
  marketContextLabel,
  recommendationKind,
  recommendationLabel,
  type RecommendationKind,
} from "@/lib/view/recommendation";
import { ownsAiCall } from "@/lib/view/owns-ai-call";
import {
  settledResultState,
  voidNote,
  type ResultState,
} from "@/lib/view/result-state";
import { teamPair, teamToTeam } from "@/lib/view/team";
import type { LeagueKey, Recommendation } from "@/lib/view/types";

// Unidades COM sinal — convenção única, centralizada em lib/format (#170).
const unitsLabel = formatUnitsSigned;

// ─── KPIs ──────────────────────────────────────────────────────────────────

export type RateView = { value: string; n: number; lowSample: boolean };

// Cor por sinal no resumo do Desempenho (#577): vem do número, nunca do texto.
// "zero" = neutro (zero na precisão de exibição, ou sem amostra).
export type SignTone = "positive" | "negative" | "zero";

function signTone(value: number | null, decimals: number): SignTone {
  if (value === null || !Number.isFinite(value)) return "zero";
  const shown = Number(value.toFixed(decimals));
  if (shown > 0) return "positive";
  if (shown < 0) return "negative";
  return "zero";
}

// Texto com sinal a partir do MESMO arredondamento do tom: o que arredonda a zero
// sai sem sinal ("0,0%", "0,00 u"), como o EV_ZERO_LABEL de lib/format-number, nunca
// "+0,0%" neutro. "—" sem valor.
function signedRounded(value: number | null, decimals: number, unit: string): string {
  if (value === null || !Number.isFinite(value)) return "—";
  const tone = signTone(value, decimals);
  if (tone === "zero") return `${formatDecimal(0, decimals)}${unit}`;
  return `${tone === "positive" ? "+" : ""}${formatDecimal(value, decimals)}${unit}`;
}

export type DashboardKpiView = {
  yieldPct: RateView;
  winRate: RateView;
  passRate: RateView;
  // CLV companheiro do Yield (#180). Strings já com sinal+unidade ("+7.7%" / "+3.2 pp")
  // ou "—" sem amostra. + = bateu o fechamento (bom).
  clvOddsRatio: RateView;
  clvNoVigDelta: RateView;
  // Retorno COM sinal ("+5,2%"; "—" sem amostra), só pro resumo do topo: o `yieldPct`
  // (formatPct, sem "+") segue no KpiCards do admin e nos segmentos.
  yieldSigned: string;
  yieldTone: SignTone;
  totalProfit: string;
  profitPositive: boolean;
  profitTone: SignTone;
  counts: {
    total: number;
    bets: number;
    passes: number;
    settled: number;
    pending: number;
    won: number;
    lost: number;
    void: number;
  };
};

function toRateView(rate: Rate): RateView {
  return { value: formatPct(rate.value), n: rate.n, lowSample: rate.lowSample };
}

// CLV é SINALIZADO (+ = bom) e numa unidade própria (% pra razão-de-odds, pp pro
// no-vig) — formatEdge dá "+7.7"/"-2.1"/null, append a unidade; null → "—".
function formatClvValue(value: number | null, unit: string): string {
  const formatted = formatEdge(value);
  return formatted === null ? "—" : `${formatted}${unit}`;
}

function toClvRateView(rate: Rate, unit: string): RateView {
  return {
    value: formatClvValue(rate.value, unit),
    n: rate.n,
    lowSample: rate.lowSample,
  };
}

export function toDashboardKpiView(kpis: DashboardKpis): DashboardKpiView {
  return {
    yieldPct: toRateView(kpis.yield),
    winRate: toRateView(kpis.winRate),
    passRate: toRateView(kpis.passRate),
    clvOddsRatio: toClvRateView(kpis.clvOddsRatio, "%"),
    clvNoVigDelta: toClvRateView(kpis.clvNoVigDelta, " pp"),
    yieldSigned: signedRounded(kpis.yield.value, 1, "%"),
    yieldTone: signTone(kpis.yield.value, 1),
    totalProfit: signedRounded(kpis.totalProfitUnits, 2, " u"),
    profitPositive: kpis.totalProfitUnits >= 0,
    profitTone: signTone(kpis.totalProfitUnits, 2),
    counts: {
      total: kpis.totalPredictions,
      bets: kpis.bets,
      passes: kpis.passes,
      settled: kpis.settled,
      pending: kpis.pending,
      won: kpis.won,
      lost: kpis.lost,
      void: kpis.void,
    },
  };
}

// ─── Segmento por mercado: régua D9 + bandas de stake (#171) ─────────────────

export type GraduationView = {
  resolved: number;
  target: number;
  graduated: boolean;
  // "12 / 30 resolvidas" — string pronta pra render.
  label: string;
};

export function toGraduationView(graduation: Graduation): GraduationView {
  return {
    resolved: graduation.resolved,
    target: graduation.target,
    graduated: graduation.graduated,
    label: `${graduation.resolved} / ${graduation.target} resolvidas`,
  };
}

export type StakeBandView = {
  band: string;
  yieldPct: RateView;
  profit: string;
};

export function toStakeBandView(band: StakeBandYield): StakeBandView {
  return {
    band: band.band,
    yieldPct: toRateView(band.yield),
    profit: unitsLabel(band.totalProfitUnits),
  };
}

export type MarketSegmentView = {
  marketKey: string;
  marketLabel: string;
  kpis: DashboardKpiView;
  graduation: GraduationView;
  stakeBands: StakeBandView[];
  // Segmento sem nenhuma aposta resolvida (yield.n === 0) → a régua/bandas
  // degradam pra "—"; sinaliza pra UI mostrar estado claro de "ainda sem dados".
  empty: boolean;
};

export function toMarketSegmentView(
  segment: MarketSegmentKpis,
  graduation: Graduation,
  stakeBands: StakeBandYield[],
): MarketSegmentView {
  return {
    marketKey: segment.marketKey,
    marketLabel: displayMarketLabel(segment.marketKey, segment.marketLabel),
    kpis: toDashboardKpiView(segment.kpis),
    graduation: toGraduationView(graduation),
    stakeBands: stakeBands.map(toStakeBandView),
    empty: segment.kpis.yield.n === 0,
  };
}

// ─── Linha da tabela ─────────────────────────────────────────────────────────

export type PredictionRowView = {
  id: string;
  matchId: string;
  // Nomes curtos de exibição (#578); `title` leva os oficiais, pro tooltip.
  home: string;
  away: string;
  title: string;
  league: LeagueKey;
  when: string;
  rec: Recommendation;
  // Tipo derivado do valor cru (cor da recomendação), nunca do rótulo de tela.
  recKind: RecommendationKind;
  // Mercado da recomendação ("Total de gols", "Ambas marcam") — "Sim" sozinho é ambíguo.
  market: string;
  odd: string;
  edge: string | null;
  confidence: string;
  status: ResultState;
  profit: string | null;
  // O número de `profit`: o tom vem daqui, nunca do texto.
  profitUnits: number | null;
  // Lucro do jogo inteiro (matchProfitTotals), igual em todas as linhas dele.
  matchTotal: MatchTotalView | null;
};

export type MatchTotalView = { text: string; tone: SignTone };

/** As análises de UM jogo: o cartão do Desempenho no celular. */
export type PredictionMatchGroup = {
  matchId: string;
  rows: PredictionRowView[];
  total: MatchTotalView | null;
};

/**
 * Lucro somado por jogo, só com duas ou mais apostas liquidadas (com uma, repetiria a
 * linha). Recebe as rows ANTES dos filtros da tabela: somado depois, o filtro "Acertou"
 * mostraria um total do jogo sem as apostas perdidas.
 */
export function matchProfitTotals(
  rows: readonly DashboardRow[],
): Map<string, MatchTotalView> {
  const settled = new Map<string, number[]>();
  for (const r of rows) {
    const units = numOrNull(r.profitUnits);
    if (r.recommendation === "pass" || units === null) continue;
    settled.set(r.matchId, [...(settled.get(r.matchId) ?? []), units]);
  }
  const totals = new Map<string, MatchTotalView>();
  for (const [matchId, units] of settled) {
    if (units.length < 2) continue;
    const sum = units.reduce((acc, n) => acc + n, 0);
    totals.set(matchId, { text: signedRounded(sum, 2, " u"), tone: signTone(sum, 2) });
  }
  return totals;
}

/** Agrupa por jogo na ordem de chegada (a tabela já vem ordenada por jogo). */
export function groupPredictionRows(
  rows: readonly PredictionRowView[],
): PredictionMatchGroup[] {
  const byMatch = new Map<string, PredictionRowView[]>();
  for (const r of rows) {
    const group = byMatch.get(r.matchId);
    if (group) group.push(r);
    else byMatch.set(r.matchId, [r]);
  }
  return [...byMatch].map(([matchId, group]) => ({
    matchId,
    rows: group,
    total: group[0].matchTotal,
  }));
}

/** Tom do lucro de uma linha (null = ainda sem resultado). */
export function profitTone(units: number | null): SignTone {
  return signTone(units, 2);
}

export function toPredictionRowView(
  row: DashboardRow,
  timeZone?: string,
  matchTotal: MatchTotalView | null = null,
): PredictionRowView {
  const profitNum = row.profitUnits === null ? null : Number(row.profitUnits);
  const league = leagueToKey(row.league);
  const pair = teamPair(row.homeTeam, row.awayTeam, league);
  return {
    id: row.predictionId,
    matchId: row.matchId,
    home: pair.home.name,
    away: pair.away.name,
    title: `${pair.home.fullName ?? pair.home.name} × ${pair.away.fullName ?? pair.away.name}`,
    league,
    // Data do JOGO (#577), não da análise: a tabela ordena por jogo.
    // Com o ano quando é de outro ano (a tabela mistura temporadas).
    when: formatKickoffAbsolute(row.kickoffAt, new Date(), timeZone, { withOtherYear: true }),
    // Tabela apertada: sigla de 3 letras no lugar de "Casa"/"Fora" (#574).
    rec: recommendationLabel(
      row.recommendation,
      row.marketKey,
      row.selectionLabel,
      { home: pair.home.short, away: pair.away.short },
      row.marketParams?.line ?? null,
    ),
    recKind: recommendationKind(row.recommendation),
    market: marketContextLabel(
      displayMarketLabel(row.marketKey, row.marketLabel),
      row.marketParams,
      row.recommendation,
    ),
    odd: formatOdd(row.oddAtRecommendation),
    edge: formatEdgePoints(row.edgePct),
    confidence: formatPct(row.confidencePct),
    status:
      row.result === null
        ? "pending"
        : settledResultState({ result: row.result, voidReason: row.voidReason }),
    profit:
      profitNum !== null && Number.isFinite(profitNum)
        ? unitsLabel(profitNum)
        : null,
    profitUnits: profitNum !== null && Number.isFinite(profitNum) ? profitNum : null,
    matchTotal,
  };
}

// ─── Gráfico (passa direto pro client component) ─────────────────────────────

export type BankrollChartPoint = BankrollPoint;

// ─── Drill-down ──────────────────────────────────────────────────────────────

const RAW_PAYLOAD_MAX = 20_000;

function stringifyPayload(payload: unknown): string {
  const json = JSON.stringify(payload, null, 2) ?? "null";
  return json.length > RAW_PAYLOAD_MAX
    ? `${json.slice(0, RAW_PAYLOAD_MAX)}\n… (truncado — ${json.length} chars)`
    : json;
}

export type PredictionDetailView = {
  id: string;
  // "Sem aposta": o banco grava `void` com lucro 0, mas não há aposta pra anular.
  isPass: boolean;
  match: {
    home: string;
    away: string;
    league: LeagueKey;
    kickoff: string;
    status: string;
    score: string;
  };
  prediction: {
    rec: Recommendation;
    market: string;
    confidence: string;
    edge: string | null;
    implied: string;
    minOdd: string;
    odd: string;
    stake: string;
    // Só rastreio, nunca renderizado (o app não aponta casa de apostas).
    bookmaker: string;
    rationale: string;
    factors: string[];
    model: string;
    promptVersion: string;
    createdAt: string;
  };
  // CLV por predição (#180): odd de entrada vs odd de FECHAMENTO. `available` =
  // houve closing line capturada na janela [KO−40min, KO]. Strings já formatadas
  // (+ = bateu o fechamento) ou "—". no-vig pode faltar (sem impliedProbPct) mesmo
  // com closing — fica "—" independente da razão-de-odds.
  clv: {
    available: boolean;
    closingOdd: string;
    oddsRatioPct: string;
    noVigDeltaPp: string;
  };
  outcome: {
    result: Exclude<ResultState, "pending">;
    profit: string;
    profitTone: SignTone;
    // Métrica de settlement market-aware: label do mercado + valor do fato do
    // jogo. Substituiu o Row legado "gols (90')" + o escalar `totalGoals` no
    // contract da view (#170). A coluna de DB total_goals foi REMOVIDA no contract
    // (Fase 5, #179) — a fonte é resultData.totalGoals (jsonb).
    settlementMetric: { label: string; value: string };
    settledAt: string;
    manual: boolean;
    // Por que foi anulada sozinha (ADR 0075); null no resto e na anulação manual.
    voidNote: string | null;
  } | null;
  aiCall: {
    model: string;
    promptVersion: string;
    inputTokens: number;
    // Parte do input lida do cache de prompt (ADR 0071); 0 = sem acerto.
    cacheReadInputTokens: number;
    outputTokens: number;
    costUsd: string;
    latencyMs: number;
    status: string;
  } | null;
  // Só populado quando o chamador é admin (protege o system prompt no inputPayload).
  // `errorMessage` (#669): o motivo da falha da chamada (ai_calls.error_message), null
  // quando ela deu certo. Rows ligadas a uma predição nunca são de prompt de texto livre
  // do usuário (ADR 0046), então o texto vai inteiro.
  rawPayloads: { input: string; output: string; errorMessage: string | null } | null;
};

export function toPredictionDetailView(
  detail: DashboardDetail,
  opts: {
    includeRawPayloads: boolean;
    closing?: ClosingSnapshot | null;
    // Fuso de exibição do usuário (#1). Undefined = fuso do runtime (legado/testes).
    timeZone?: string;
  },
): PredictionDetailView {
  const { prediction, match, outcome } = detail;
  // Row templada do best bet code_jev (#512): a ai_call é a narração de outro
  // mercado → nem custo/tokens/status nem payloads crus aparecem aqui.
  const aiCall = ownsAiCall(prediction) ? detail.aiCall : null;
  const now = new Date();
  const score =
    match.homeScore !== null && match.awayScore !== null
      ? `${match.homeScore}-${match.awayScore}`
      : "—";

  // Key do mercado resolvida pela query (LEFT JOIN markets). Coalesce null→
  // "over_under" pras rows sem marketId (históricas pré-backfill), igual ao
  // getUserDashboardRows. Alimenta recToken (display da seleção) E o label da
  // métrica de settlement.
  const marketKey = detail.marketKey ?? "over_under";
  const presentation = getDisplayPresentation(marketKey);

  // CLV (#180): odd de entrada vs odd de fechamento da seleção escolhida. impliedSumTarget
  // do descriptor mantém o no-vig na MESMA escala de impliedProbPct. Sem closing → tudo "—".
  const closing = opts.closing ?? null;
  const clv = computeClv({
    oddRec: numOrNull(prediction.oddAtRecommendation),
    oddClose: numOrNull(closing?.oddClose),
    overroundPctClose: numOrNull(closing?.overroundPctClose),
    recImpliedPct: numOrNull(prediction.impliedProbPct),
    impliedSumTarget: getDescriptor(marketKey)?.impliedSumTarget ?? 1,
  });

  const detailTeams = {
    home: teamToTeam(match.homeTeam, leagueToKey(match.league)).name,
    away: teamToTeam(match.awayTeam, leagueToKey(match.league)).name,
  };
  return {
    id: prediction.id,
    isPass: recommendationKind(prediction.recommendation) === "pass",
    match: {
      // Nomes curtos de exibição (#578), título do detalhe.
      home: detailTeams.home,
      away: detailTeams.away,
      league: leagueToKey(match.league),
      kickoff: formatKickoffAbsolute(match.kickoffAt, now, opts.timeZone),
      status: match.status,
      score,
    },
    prediction: {
      // marketKey resolvido pela query (LEFT JOIN markets); seleção sem rótulo na
      // apresentação (artilheiro/assistência) cai no label do DB (nome do jogador).
      rec: recommendationLabel(
        prediction.recommendation,
        marketKey,
        detail.selectionLabel,
        detailTeams,
        prediction.marketParams?.line ?? null,
      ),
      market: marketContextLabel(
        detail.marketLabel
          ? displayMarketLabel(marketKey, detail.marketLabel)
          : presentation.marketLabel,
        prediction.marketParams,
        prediction.recommendation,
      ),
      confidence: formatPct(prediction.confidencePct),
      edge: formatEdgePoints(prediction.edgePct),
      implied: formatPct(prediction.impliedProbPct),
      minOdd: formatOdd(prediction.minimumOdd),
      odd: formatOdd(prediction.oddAtRecommendation),
      stake: formatStakeUnits(prediction.stakeUnits) ?? "—",
      bookmaker: prediction.bookmaker ?? "—",
      rationale: prediction.rationale,
      factors: prediction.keyFactors,
      model: formatModelName(prediction.modelVersion),
      promptVersion: prediction.promptVersion,
      createdAt: formatKickoffAbsolute(prediction.createdAt, now, opts.timeZone),
    },
    clv: {
      available: closing !== null,
      closingOdd: formatOdd(closing?.oddClose ?? null),
      oddsRatioPct: formatClvValue(clv.oddsRatioPct, "%"),
      noVigDeltaPp: formatClvValue(clv.noVigDeltaPp, " pp"),
    },
    outcome: outcome
      ? {
          result: settledResultState(outcome),
          profit: unitsLabel(Number(outcome.profitUnits)),
          profitTone: profitTone(Number(outcome.profitUnits)),
          // Métrica de settlement registry-driven pela apresentação do mercado
          // RESOLVIDO da row (marketKey do join): over/under → total de gols
          // (byte-idêntico ao legado), 1X2 → placar, btts → Sim/Não. Fonte: o
          // resultData jsonb (a coluna legada total_goals saiu do read path na
          // Fase 5); rows sem resultData degradam pra "—" (nunca fabricam 0).
          settlementMetric: {
            label: presentation.settlementMetricLabel,
            value: presentation.settlementMetricValue(
              outcome.resultData ?? null,
              outcome.resultData?.totalGoals ?? null,
            ),
          },
          settledAt: formatKickoffAbsolute(outcome.settledAt, now, opts.timeZone),
          manual: outcome.overrideByUserId !== null,
          voidNote: voidNote(outcome.voidReason),
        }
      : null,
    aiCall: aiCall
      ? {
          model: formatModelName(aiCall.model),
          promptVersion: aiCall.promptVersion,
          inputTokens: aiCall.inputTokens,
          cacheReadInputTokens: aiCall.cacheReadInputTokens,
          outputTokens: aiCall.outputTokens,
          costUsd: formatCostUsd(aiCall.costUsd),
          latencyMs: aiCall.latencyMs,
          status: aiCall.status,
        }
      : null,
    rawPayloads:
      opts.includeRawPayloads && aiCall
        ? {
            input: stringifyPayload(aiCall.inputPayload),
            output: stringifyPayload(aiCall.outputPayload),
            errorMessage: aiCall.errorMessage,
          }
        : null,
  };
}
