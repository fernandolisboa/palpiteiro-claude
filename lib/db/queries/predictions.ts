import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lte,
  lt,
  ne,
  sql,
} from "drizzle-orm";

import {
  aiCalls,
  marketSelections,
  markets,
  matches,
  predictionOutcomes,
  predictionSelectionOdds,
  predictions,
} from "@/db/schema";
import { db } from "@/lib/db";

export type DbPrediction = typeof predictions.$inferSelect;
export type DbAiCall = typeof aiCalls.$inferSelect;
export type DbMatch = typeof matches.$inferSelect;
export type DbPredictionOutcome = typeof predictionOutcomes.$inferSelect;

export type PredictionWithAiCall = {
  prediction: DbPrediction;
  // Só o custo: é o único campo que as views leem. Selecionar a row inteira trazia os
  // payloads jsonb (prompt + resposta, dezenas de KB por análise) a cada render da
  // página do jogo, pra todas as (re)análises do histórico.
  aiCall: Pick<DbAiCall, "costUsd"> | null;
  // Identidade de mercado da predição, resolvida por LEFT JOIN (#170): a row só
  // carrega marketId nullable, não a key. `marketKey` alimenta o registry de
  // apresentação na view (labels/scenarioLabel); a seleção recomendada vem de
  // prediction.recommendation, então o join de market_selections é desnecessário.
  // Nullable em históricas sem mercado backfillado → o chamador faz coalesce
  // 'over_under'.
  marketKey: string | null;
  // Candidate set N-vias CONGELADO desta predição (#173), uma entrada por seleção
  // do mercado (key resolvida via market_selections). Alimenta a grade N-vias do
  // toAnalysisView ao REABRIR uma predição passada — sem ela a grade 1X2 não
  // renderiza. over/under tem 2 rows e cai no caminho binário; 1X2 tem 3 e dispara
  // o caminho N-vias. `modelProbPct` é NULLABLE (backfill histórico / over/under
  // pré-#173 não a grava; artilheiro/assistência só têm prob pros jogadores que o
  // modelo estimou). Vazio em predições antigas sem PSO. numeric → string no
  // Drizzle: Number() na fronteira; null segue null ("sem estimativa" ≠ 0%, #533).
  selections: {
    key: string;
    modelProbPct: number | null;
    odd: number | null;
    label?: string;
  }[];
};

// Mapeia uma row de prediction_selection_odds pra a forma da view. Casa ÚNICA da
// regra (usada por getPredictionHistoryForMatch): numeric → string no Drizzle →
// Number() na fronteira (gotcha drizzle-numeric-returns-string). `modelProbPct` e
// `odd` PRESERVAM null (Number(null) viraria um 0 errado: 0% de chance afirmaria uma
// estimativa que o modelo não fez). `label` (market_selections.label, #290) viaja
// pra a view preferir o nome do jogador à key crua em mercados dynamicSelections
// (scorer); inerte pros demais (label é o seed).
function mapSelectionRow(s: {
  key: string;
  label: string;
  odd: string | null;
  modelProbPct: string | null;
}): {
  key: string;
  modelProbPct: number | null;
  odd: number | null;
  label: string;
} {
  return {
    key: s.key,
    label: s.label,
    modelProbPct: s.modelProbPct === null ? null : Number(s.modelProbPct),
    odd: s.odd === null ? null : Number(s.odd),
  };
}

// Candidate set congelado (uma entrada por seleção) de TODAS as predições numa
// query BATCHEADA (inArray) — evita N+1 (uma query extra, independente do tamanho do
// histórico). SEAM nomeado extraído de getPredictionHistoryForMatch (#372):
// SQL/ordenação/join byte-idêntica ao inline anterior — pura legibilidade + costura
// pra um futuro Suspense, sem mudança de comportamento. `[]` em entrada vazia (o
// caller já guarda emptiness antes de chamar). orderBy(asc(predictionId),
// asc(sortOrder)): predictionId agrupa as rows de cada predição num bloco contíguo;
// sortOrder dá a ordem canônica DENTRO do bloco (over,under / home,draw,away) sem
// depender de ordem de stream implícita.
async function getSelectionsForPredictionIds(predIds: string[]) {
  if (predIds.length === 0) return [];
  return db
    .select({
      predictionId: predictionSelectionOdds.predictionId,
      key: marketSelections.key,
      label: marketSelections.label,
      odd: predictionSelectionOdds.odd,
      modelProbPct: predictionSelectionOdds.modelProbPct,
    })
    .from(predictionSelectionOdds)
    .innerJoin(
      marketSelections,
      eq(predictionSelectionOdds.selectionId, marketSelections.id)
    )
    .where(inArray(predictionSelectionOdds.predictionId, predIds))
    .orderBy(
      asc(predictionSelectionOdds.predictionId),
      asc(marketSelections.sortOrder)
    );
}

/**
 * Histórico COMPLETO de predições de um jogo para um usuário, mais recente
 * primeiro — uma row rica por (re)análise (marketKey + candidate set congelado),
 * SEM limit: o chamador recebe cada (re)análise.
 *
 * A match page mapeia cada row por toAnalysisView pra renderizar o MESMO
 * <AnalysisResult/> market-agnostic tanto da análise ATUAL (history[0]) quanto de
 * cada ANTERIOR (history.slice(1) — a seção colapsável "análises anteriores", #204).
 * Daí a forma rica: `marketKey` alimenta o registry de apresentação (NUNCA hardcodar
 * over/under) e `selections` alimenta a grade N-vias (1X2). Escopada por (matchId E
 * userId) — nunca vaza predições de outro usuário (AC2). Ordem DETERMINÍSTICA via o
 * tiebreak desc(id): a lista inteira é renderizada agora, então um empate de
 * createdAt não pode reordenar entre requests.
 */
export async function getPredictionHistoryForMatch(
  matchId: string,
  userId: string
): Promise<PredictionWithAiCall[]> {
  const rows = await db
    .select({
      prediction: predictions,
      aiCall: { costUsd: aiCalls.costUsd },
      // LEFT (não INNER): uma row sem mercado (histórica não backfillada) ainda
      // volta — key null, a view coalesce pra 'over_under'.
      marketKey: markets.key,
    })
    .from(predictions)
    .leftJoin(aiCalls, eq(predictions.aiCallId, aiCalls.id))
    .leftJoin(markets, eq(predictions.marketId, markets.id))
    .where(
      and(eq(predictions.matchId, matchId), eq(predictions.userId, userId))
    )
    .orderBy(desc(predictions.createdAt), desc(predictions.id));

  if (rows.length === 0) return [];

  // Candidate set congelado (batcheado, sem N+1) de TODAS as predições via helper
  // nomeado getSelectionsForPredictionIds (#372). Depende dos predIds derivados da
  // 1ª query (data dependency real: o inArray vem dos ids retornados), então NÃO é
  // colapsável num Promise.all([q1,q2]) — a concorrência genuína (com a query de
  // palpites) já vive no Promise.all da match page.
  const predIds = rows.map((r) => r.prediction.id);
  const selRows = await getSelectionsForPredictionIds(predIds);

  // Agrupa por predictionId; cada grupo já vem em sortOrder asc (orderBy acima).
  const selByPrediction = new Map<
    string,
    ReturnType<typeof mapSelectionRow>[]
  >();
  for (const s of selRows) {
    const list = selByPrediction.get(s.predictionId) ?? [];
    list.push(mapSelectionRow(s));
    selByPrediction.set(s.predictionId, list);
  }

  return rows.map((r) => ({
    ...r,
    selections: selByPrediction.get(r.prediction.id) ?? [],
  }));
}

// Minimum elapsed time after kickoff before a fixture is worth polling for a
// settlement result: 90' + halftime + stoppage, with margin. Settlement reads
// the 90' regulation score, so we don't need to wait out extra time. Exported:
// getPendingPalpiteSettlements (lib/db/queries/palpites.ts) reuses the SAME cutoff
// so the two settlement paths never drift (PLAN-314 §3.3).
export const SETTLEMENT_MIN_ELAPSED_MS = 150 * 60 * 1000;

export type PendingSettlement = {
  predictionId: string;
  recommendation: DbPrediction["recommendation"];
  // Dispatch do settlement plugável (#166): settlement_rule_key do mercado e a
  // key da seleção escolhida, resolvidos por LEFT JOIN. Nullable: uma row sem
  // mercado/seleção (não ocorre pós-backfill) NÃO some do pending set — chega ao
  // settle, que a bucketa.
  settlementRuleKey: string | null;
  selectionKey: string | null;
  marketParams: DbPrediction["marketParams"];
  oddAtRecommendation: DbPrediction["oddAtRecommendation"];
  stakeUnits: DbPrediction["stakeUnits"];
  matchId: string;
  league: DbMatch["league"];
  kickoffAt: Date;
  homeTeam: string;
  awayTeam: string;
  resultCheckedAt: Date | null;
  resultAnsweredAt: Date | null;
};

/**
 * Predictions still awaiting settlement: no prediction_outcomes row yet and
 * their match kicked off long enough ago to have a 90' result. A prediction
 * already settled OR manually overridden has an outcome row, so the LEFT JOIN
 * IS NULL filter excludes it — i.e. a manual override always wins and is never
 * re-touched by the cron.
 */
export async function getPendingSettlementPredictions(
  now: Date = new Date()
): Promise<PendingSettlement[]> {
  const cutoff = new Date(now.getTime() - SETTLEMENT_MIN_ELAPSED_MS);
  return db
    .select({
      predictionId: predictions.id,
      recommendation: predictions.recommendation,
      // LEFT (não INNER): uma row sem mercado/seleção não é silenciosamente
      // dropada do pending set — chega ao settle, que a bucketa.
      settlementRuleKey: markets.settlementRuleKey,
      selectionKey: marketSelections.key,
      marketParams: predictions.marketParams,
      oddAtRecommendation: predictions.oddAtRecommendation,
      stakeUnits: predictions.stakeUnits,
      matchId: matches.id,
      league: matches.league,
      kickoffAt: matches.kickoffAt,
      homeTeam: matches.homeTeam,
      awayTeam: matches.awayTeam,
      resultCheckedAt: matches.resultCheckedAt,
      resultAnsweredAt: matches.resultAnsweredAt,
    })
    .from(predictions)
    .innerJoin(matches, eq(predictions.matchId, matches.id))
    .leftJoin(markets, eq(predictions.marketId, markets.id))
    .leftJoin(
      marketSelections,
      eq(predictions.selectionId, marketSelections.id)
    )
    .leftJoin(
      predictionOutcomes,
      eq(predictionOutcomes.predictionId, predictions.id)
    )
    .where(and(isNull(predictionOutcomes.id), lt(matches.kickoffAt, cutoff)))
    .orderBy(desc(matches.kickoffAt));
}

// Um jogo perto do kickoff com ≥1 predição non-pass, + as keys de mercado distintas
// dessas predições (pra resolver os descriptors a capturar). `match` é a row inteira
// (ensureOddsSnapshotsFresh a consome).
export type NearKickoffMatch = {
  match: DbMatch;
  marketKeys: string[];
};

/**
 * Jogos com KO em (now, now+lookahead] que têm ≥1 predição NON-PASS (CLV, #180).
 * Filtra `recommendation != 'pass'` E `selectionId IS NOT NULL` (sem captura pra
 * pass — economia de quota, AC do #180) e status scheduled/live (não captura jogo
 * cancelado/adiado/já-finalizado). Agrupa em JS as keys de mercado distintas por
 * jogo: o caller resolve os descriptors e captura SÓ esses mercados. Rows sem
 * marketKey (histórica não-backfillada) são dropadas (não há descriptor a buscar).
 */
export async function getNonPassPredictionsNearKickoff(args: {
  now?: Date;
  lookaheadMs: number;
}): Promise<NearKickoffMatch[]> {
  const now = args.now ?? new Date();
  const until = new Date(now.getTime() + args.lookaheadMs);

  const rows = await db
    .select({ match: matches, marketKey: markets.key })
    .from(predictions)
    .innerJoin(matches, eq(predictions.matchId, matches.id))
    .leftJoin(markets, eq(predictions.marketId, markets.id))
    .where(
      and(
        ne(predictions.recommendation, "pass"),
        isNotNull(predictions.selectionId),
        // Reconferência com a escalação (#619): uma virada pra aposta perto do apito
        // nunca gasta crédito de closing line (ela já fica fora do CLV no dashboard).
        sql`${predictions.judgments}->'recheck' IS NULL`,
        inArray(matches.status, ["scheduled", "live"]),
        gt(matches.kickoffAt, now),
        lte(matches.kickoffAt, until)
      )
    )
    .orderBy(asc(matches.kickoffAt));

  // Agrupa por jogo, keys de mercado distintas (Set). Sem marketKey → ignora.
  const byMatch = new Map<string, { match: DbMatch; keys: Set<string> }>();
  for (const r of rows) {
    if (!r.marketKey) continue;
    const entry = byMatch.get(r.match.id);
    if (entry) entry.keys.add(r.marketKey);
    else
      byMatch.set(r.match.id, { match: r.match, keys: new Set([r.marketKey]) });
  }
  return [...byMatch.values()].map((e) => ({
    match: e.match,
    marketKeys: [...e.keys],
  }));
}

/**
 * Jogos agendados com kickoff à frente que têm alguma predição de PRÉ-JOGO (#680, ADR
 * 0074). Fonte do índice no KV que deixa os crons de 10/30 min (reconferência com a
 * escalação, closing line) saírem sem tocar no Postgres quando não há jogo analisado
 * perto do apito. Superconjunto dos candidatos dos dois crons: eles refinam no banco.
 */
export async function getUpcomingAnalyzedKickoffs(args: {
  now?: Date;
}): Promise<{ matchId: string; kickoffAt: Date }[]> {
  const now = args.now ?? new Date();
  return db
    .selectDistinct({ matchId: matches.id, kickoffAt: matches.kickoffAt })
    .from(predictions)
    .innerJoin(matches, eq(predictions.matchId, matches.id))
    .where(
      and(
        eq(predictions.isLive, false),
        inArray(matches.status, ["scheduled", "live"]),
        gt(matches.kickoffAt, now)
      )
    );
}

export type PredictionForOverride = {
  prediction: DbPrediction;
  match: DbMatch;
  outcome: DbPredictionOutcome | null;
};

export async function getPredictionForOverride(
  predictionId: string
): Promise<PredictionForOverride | null> {
  const rows = await db
    .select({
      prediction: predictions,
      match: matches,
      outcome: predictionOutcomes,
    })
    .from(predictions)
    .innerJoin(matches, eq(predictions.matchId, matches.id))
    .leftJoin(
      predictionOutcomes,
      eq(predictionOutcomes.predictionId, predictions.id)
    )
    .where(eq(predictions.id, predictionId))
    .limit(1);
  return rows[0] ?? null;
}

export async function getAiCallById(id: string): Promise<DbAiCall | null> {
  const rows = await db
    .select()
    .from(aiCalls)
    .where(eq(aiCalls.id, id))
    .limit(1);
  return rows[0] ?? null;
}

export type RecentPredictionRow = {
  predictionId: string;
  matchId: string;
  homeTeam: string;
  awayTeam: string;
  league: DbMatch["league"];
  // Data do jogo: o cartão de "Suas predições recentes" mostra quando é o jogo (#577).
  kickoffAt: Date;
  recommendation: DbPrediction["recommendation"];
  // Mercado/seleção pro display (#539): sem eles o card mostrava "HOME" cru e não
  // dizia de qual mercado era. null = row sem marketId/selectionId (legado/pass).
  marketKey: string | null;
  marketLabel: string | null;
  marketParams: DbPrediction["marketParams"];
  selectionLabel: string | null;
  edgePct: DbPrediction["edgePct"];
  // Leitura ao vivo (#580, ADR 0060): o cartão mostra o selo. Sem filtro aqui.
  isLive: boolean;
  // Reconferência com a escalação (#619): não conta pra ordem dos cartões.
  isRecheck: boolean;
  createdAt: Date;
};

/**
 * "Suas predições recentes" (/jogos), um cartão por jogo (ADR 0058, emenda a ADR 0020
 * D4): os `matchLimit` jogos que o usuário analisou por último (pela predição mais
 * recente de cada um) e TODAS as predições dele nesses jogos, mais novas primeiro. A
 * dedup por mercado (a mais recente vence, a chave dos KPIs) fica na view
 * (`toRecentMatchViews`), que também ordena os jogos. Duas idas ao banco: os jogos,
 * depois as predições deles; sem jogo analisado, a segunda nem acontece.
 */
export async function getRecentPredictedMatchesByUser(
  userId: string,
  matchLimit = 5
): Promise<RecentPredictionRow[]> {
  // A reconferência com a escalação (#619) é do cron, não uma análise do usuário: não
  // puxa o jogo pro topo. O jogo sempre tem o pai (a reconferência nasce dele).
  const lastAnalysis = sql`max(${predictions.createdAt}) filter (where ${predictions.judgments}->'recheck' is null)`;
  const recentMatches = await db
    .select({ matchId: predictions.matchId })
    .from(predictions)
    .where(eq(predictions.userId, userId))
    .groupBy(predictions.matchId)
    // Desempate por jogo: com o mesmo max(createdAt), o corte do limit não varia.
    .orderBy(sql`${lastAnalysis} desc nulls last`, desc(predictions.matchId))
    .limit(matchLimit);
  if (recentMatches.length === 0) return [];
  return db
    .select({
      predictionId: predictions.id,
      matchId: predictions.matchId,
      homeTeam: matches.homeTeam,
      awayTeam: matches.awayTeam,
      league: matches.league,
      kickoffAt: matches.kickoffAt,
      recommendation: predictions.recommendation,
      marketKey: markets.key,
      marketLabel: markets.label,
      marketParams: predictions.marketParams,
      selectionLabel: marketSelections.label,
      edgePct: predictions.edgePct,
      isLive: predictions.isLive,
      isRecheck: sql<boolean>`(${predictions.judgments}->'recheck') is not null`,
      createdAt: predictions.createdAt,
    })
    .from(predictions)
    .innerJoin(matches, eq(predictions.matchId, matches.id))
    .leftJoin(markets, eq(predictions.marketId, markets.id))
    .leftJoin(marketSelections, eq(predictions.selectionId, marketSelections.id))
    .where(
      and(
        eq(predictions.userId, userId),
        inArray(
          predictions.matchId,
          recentMatches.map((m) => m.matchId)
        )
      )
    )
    // Mesmo desempate da primeira query (matchId desc), depois a própria predição.
    .orderBy(desc(predictions.createdAt), desc(predictions.matchId), desc(predictions.id));
}
