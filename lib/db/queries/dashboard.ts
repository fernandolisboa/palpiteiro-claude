import { and, desc, eq, sql, type SQL } from "drizzle-orm";

import {
  aiCalls,
  marketSelections,
  markets,
  matches,
  predictionOutcomes,
  predictions,
} from "@/db/schema";
import { db } from "@/lib/db";
import type { DashboardRow } from "@/lib/dashboard/kpis";

import type {
  DbAiCall,
  DbMatch,
  DbPrediction,
  DbPredictionOutcome,
} from "./predictions";

// Fallback market(text)→key pras rows SEM marketId (históricas pré-backfill, e
// qualquer ambiente onde o backfill #162 — script manual, NÃO migration — não
// rodou: CI, pglite, preview fresh). O único valor histórico da coluna legada
// `market` (ex-enum single-value) mapeia pra key de seed `over_under` (migration
// 0009), coberto pelo default. Coalesce SEMPRE pra uma key válida — nunca null/
// "unknown" — ou a paridade quebra. Map vazio: o `|| "over_under"` cobre o legado.
const MARKET_ENUM_TO_KEY: Record<string, string> = {};

// `market` é nullable desde o expand multi-mercado (#173): rows de mercado novo
// gravam `market=null` (fonte de verdade = marketId, resolvido pelo LEFT JOIN
// acima). Aqui só importam as rows SEM marketId; null/desconhecido coalesce pra
// "over_under" exatamente como o enum legado — o caso real é só over/under.
export function marketEnumToKey(market: string | null): string {
  return (market !== null && MARKET_ENUM_TO_KEY[market]) || "over_under";
}

// Label de fallback espelha markets.label do seed 0009 (single-source quando o
// join resolve; defensivo aqui pra rows sem marketId).
const MARKET_KEY_TO_LABEL: Record<string, string> = {
  over_under: "Over/Under gols",
};

function marketLabelForKey(key: string): string {
  return MARKET_KEY_TO_LABEL[key] ?? key;
}

// Row crua do select (markets via LEFT JOIN → key/label NULL quando a row não tem
// marketId). `toDashboardRow` é PURA + exportada pra testar o coalesce — o caminho
// PRIMÁRIO de paridade (marketId null → over_under) — sem subir um banco.
// `closingOdd`/`closingOverroundPct` NÃO vêm da query (são enriquecidos pós-dedup
// por enrichDashboardRowsWithClosing) → ficam fora do raw e nascem null aqui.
export type RawUserDashboardRow = Omit<
  DashboardRow,
  "marketKey" | "marketLabel" | "closingOdd" | "closingOverroundPct"
> & {
  market: string | null;
  marketKey: string | null;
  marketLabel: string | null;
};

export function toDashboardRow({
  market,
  marketKey,
  marketLabel,
  ...rest
}: RawUserDashboardRow): DashboardRow {
  const key = marketKey ?? marketEnumToKey(market);
  return {
    ...rest,
    marketKey: key,
    marketLabel: marketLabel ?? marketLabelForKey(key),
    closingOdd: null,
    closingOverroundPct: null,
  };
}

export type DashboardRowsOptions = {
  /**
   * Leituras ao vivo (#580, ADR 0060)? Default `false`: só pré-jogo. O filtro fica NA
   * QUERY, antes do `keepLatestPerMatch`: uma leitura ao vivo (`pass`) do mesmo jogo e
   * mercado, mais nova, apagaria a aposta pré-jogo no dedup (KPIs, CLV, gate do Kelly).
   */
  live?: boolean;
};

// `judgments` null (caminho LLM) também passa: `NULL->'recheck'` é NULL.
export const notLineupRecheck = sql`${predictions.judgments}->'recheck' IS NULL`;

// Select compartilhado das rows do dashboard; `userId` null = todos (só admin).
async function selectDashboardRows(
  userId: string | null,
  { live = false }: DashboardRowsOptions = {},
): Promise<DashboardRow[]> {
  const filters: SQL[] = [
    eq(predictions.isLive, live),
    // Reconferência com a escalação (#619, ADR 0020 adendo): também fora, antes do
    // dedup. Recalculada com odds anteriores à escalação, ela inflaria edge/Yield/CLV e
    // tomaria o lugar da análise original no "mais recente". A calibração a mantém.
    notLineupRecheck,
  ];
  if (userId !== null) filters.push(eq(predictions.userId, userId));
  const rows = await db
    .select({
      predictionId: predictions.id,
      matchId: predictions.matchId,
      recommendation: predictions.recommendation,
      market: predictions.market,
      marketKey: markets.key,
      marketLabel: markets.label,
      league: matches.league,
      homeTeam: matches.homeTeam,
      awayTeam: matches.awayTeam,
      stakeUnits: predictions.stakeUnits,
      oddAtRecommendation: predictions.oddAtRecommendation,
      edgePct: predictions.edgePct,
      confidencePct: predictions.confidencePct,
      createdAt: predictions.createdAt,
      result: predictionOutcomes.result,
      voidReason: predictionOutcomes.voidReason,
      profitUnits: predictionOutcomes.profitUnits,
      settledAt: predictionOutcomes.settledAt,
      // CLV (#180): identidade da seleção/linha + insumos do CLV no-vig.
      selectionId: predictions.selectionId,
      selectionLabel: marketSelections.label,
      marketId: predictions.marketId,
      marketParams: predictions.marketParams,
      kickoffAt: matches.kickoffAt,
      impliedProbPct: predictions.impliedProbPct,
      isLive: predictions.isLive,
    })
    .from(predictions)
    .innerJoin(matches, eq(predictions.matchId, matches.id))
    .leftJoin(markets, eq(predictions.marketId, markets.id))
    .leftJoin(marketSelections, eq(predictions.selectionId, marketSelections.id))
    .leftJoin(
      predictionOutcomes,
      eq(predictionOutcomes.predictionId, predictions.id),
    )
    .where(and(...filters))
    .orderBy(desc(predictions.createdAt));

  return rows.map(toDashboardRow);
}

/**
 * Todas as predições do usuário (+ outcome, se liquidado) pro dashboard. Lean:
 * só o necessário pra KPIs, gráfico e tabela. SCOPED por `userId` — base de toda
 * a privacidade per-user. Outcome via LEFT JOIN (null = pendente).
 *
 * LEFT JOIN markets (espelha o precedente em predictions.ts:120) resolve a key
 * CANÔNICA do mercado. `markets.key` null (row sem marketId) cai no fallback
 * enum→key, coalescendo pra `over_under` — o caminho PRIMÁRIO de paridade onde
 * o backfill não rodou, não só defensivo (R2).
 */
export async function getUserDashboardRows(
  userId: string,
  options: DashboardRowsOptions = {},
): Promise<DashboardRow[]> {
  return selectDashboardRows(userId, options);
}

/**
 * Mesmas rows de getUserDashboardRows, de TODOS os usuários. SÓ pra superfícies
 * admin (gate do Kelly em /admin/motor/calibracao, ADR 0039): o CLV mede o modelo, não
 * o usuário. Nunca usar numa página de usuário (quebra a privacidade per-user).
 */
export async function getAllDashboardRows(
  options: DashboardRowsOptions = {},
): Promise<DashboardRow[]> {
  return selectDashboardRows(null, options);
}

export type DashboardDetail = {
  prediction: DbPrediction;
  match: DbMatch;
  outcome: DbPredictionOutcome | null;
  aiCall: DbAiCall | null;
  // Key CANÔNICA do mercado, resolvida por LEFT JOIN markets (espelha
  // getUserDashboardRows). Alimenta recToken/settlementMetricLabel da detail view
  // (1X2 → "Casa"/label do mercado, não o default over_under). Nullable em rows sem
  // marketId (históricas pré-backfill) → o chamador faz coalesce 'over_under'.
  marketKey: string | null;
  marketLabel: string | null;
  // market_selections.label (null em pass / sem selectionId). Display do
  // artilheiro/assistência, cuja key a apresentação não sabe rotular (#539).
  selectionLabel: string | null;
};

/**
 * Detalhe de UMA predição pro drill-down. SCOPED: `predictions.id = ? AND
 * predictions.userId = ?` — retorna null se a predição não for do usuário, então
 * a página dá 404 e ninguém vê predição/payload de outro usuário.
 *
 * LEFT JOIN markets (espelha getUserDashboardRows / predictions.ts) resolve a key
 * canônica do mercado pra a detail view rotular 1X2 corretamente; null (row sem
 * marketId) cai no coalesce 'over_under' do view-mapper.
 */
export async function getPredictionDetailForUser(
  predictionId: string,
  userId: string,
): Promise<DashboardDetail | null> {
  const rows = await db
    .select({
      prediction: predictions,
      match: matches,
      outcome: predictionOutcomes,
      aiCall: aiCalls,
      marketKey: markets.key,
      marketLabel: markets.label,
      selectionLabel: marketSelections.label,
    })
    .from(predictions)
    .innerJoin(matches, eq(predictions.matchId, matches.id))
    .leftJoin(
      predictionOutcomes,
      eq(predictionOutcomes.predictionId, predictions.id),
    )
    .leftJoin(aiCalls, eq(predictions.aiCallId, aiCalls.id))
    .leftJoin(markets, eq(predictions.marketId, markets.id))
    .leftJoin(marketSelections, eq(predictions.selectionId, marketSelections.id))
    .where(and(eq(predictions.id, predictionId), eq(predictions.userId, userId)))
    .limit(1);
  return rows[0] ?? null;
}
