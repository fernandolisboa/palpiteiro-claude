import type { PalpiteResultData, VoidReason } from "@/db/schema";
import { insertPalpiteOutcomeIfAbsent } from "@/lib/db/queries/palpite-outcomes";
import {
  attemptsExceedCap,
  incrementAttempt,
} from "@/lib/db/queries/palpite-settlement-attempts";
import {
  getPendingPalpiteSettlements,
  type PendingPalpiteSettlement,
} from "@/lib/db/queries/palpites";
import {
  createSettler,
  settleByMatch,
  type FinalMatch,
  type Settler,
  type SettlerSummary,
} from "@/lib/settlement/by-match";
import { isCardsCovered } from "@/lib/settlement/cards-coverage";
import { extractCardCount } from "@/lib/settlement/extract-cards-from-web";
import { palpiteFacts } from "@/lib/settlement/palpite-result-data";
import {
  EVENT_BACKED_PALPITE_TYPES,
  PALPITE_SETTLEMENT_RULES,
  WEB_GROUNDED_PALPITE_TYPES,
} from "@/lib/settlement/rules/palpite-dispatch";

export type PalpiteSettlementSummary = SettlerSummary<"won" | "lost" | "void">;

type PalpiteOutcome = {
  result: "won" | "lost" | "void";
  resultData: PalpiteResultData | null;
  voidReason: VoidReason | null;
};

/**
 * Contagem de amarelos por busca web (#394, ADR 0033). Uma extração serve todas as
 * linhas de cartão do jogo; null = não reconciliou.
 *
 * GATES DE GASTO, nesta ordem e todos antes da chamada paga: liga coberta (hoje
 * nenhuma), jogo encerrado (quem chama só chega aqui com placar final) e o limite de
 * tentativas por palpite. A tentativa conta ANTES da chamada e em toda linha, pra todas
 * chegarem ao limite juntas.
 */
function createCardCounter(now: Date) {
  const byMatch = new Map<string, Promise<number | null>>();
  return async (p: PendingPalpiteSettlement): Promise<number | null> => {
    if (!isCardsCovered(p.league)) return null;
    if (await attemptsExceedCap(p.palpiteId)) return null;
    await incrementAttempt(p.palpiteId, now);
    let count = byMatch.get(p.matchId);
    if (!count) {
      count = extractCardCount(
        {
          league: p.league,
          kickoffAt: p.kickoffAt.toISOString(),
          homeTeam: p.homeTeam,
          awayTeam: p.awayTeam,
        },
        { userId: p.userId, matchId: p.matchId },
      );
      byMatch.set(p.matchId, count);
    }
    return count;
  };
}

/**
 * Palpites settleable sem resultado. Dispatch por TIPO (#354): placar exato, margem e
 * clean sheet saem do placar de 90'; placar do 1º tempo, do intervalo; primeiro a marcar,
 * do placar ou dos eventos. ORTOGONAL às recomendações (ADR 0028): só compartilha a
 * consulta do jogo.
 */
export async function loadPalpiteSettler(
  now: Date,
): Promise<{ settler: Settler; summary: PalpiteSettlementSummary }> {
  const rows = await getPendingPalpiteSettlements(now);
  const summary: PalpiteSettlementSummary = {
    considered: rows.length,
    settled: 0,
    alreadySettled: 0,
    skipped: 0,
    errors: 0,
    byResult: { won: 0, lost: 0, void: 0 },
  };
  const countCards = createCardCounter(now);

  async function compute(
    p: PendingPalpiteSettlement,
    match: FinalMatch,
  ): Promise<PalpiteOutcome> {
    let resultData = await palpiteFacts(match, {
      needsFirstToScore: EVENT_BACKED_PALPITE_TYPES.has(p.type),
    });
    if (WEB_GROUNDED_PALPITE_TYPES.has(p.type)) {
      const count = await countCards(p);
      if (count !== null) resultData = { ...resultData, yellowCardsTotal: count };
    }
    const result = PALPITE_SETTLEMENT_RULES[p.type](p.params, resultData);
    return { result, resultData, voidReason: null };
  }

  const settler = createSettler({
    scope: "settlement_palpites",
    rows,
    summary,
    rowId: (p) => p.palpiteId,
    compute,
    voided: (_p, voidReason): PalpiteOutcome => ({
      result: "void",
      resultData: null,
      voidReason,
    }),
    insert: (p, outcome) =>
      insertPalpiteOutcomeIfAbsent({ palpiteId: p.palpiteId, ...outcome }),
  });
  return { settler, summary };
}

/** Só os palpites. O cron roda os três tipos juntos (lib/settlement/run.ts). */
export async function settlePendingPalpites(
  now: Date = new Date(),
): Promise<PalpiteSettlementSummary> {
  const { settler, summary } = await loadPalpiteSettler(now);
  await settleByMatch([settler], { now });
  return summary;
}
