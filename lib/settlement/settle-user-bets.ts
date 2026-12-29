import type { PalpiteResultData, VoidReason } from "@/db/schema";
import {
  getPendingUserBetLegSettlements,
  insertBetLegOutcomeIfAbsent,
  type PendingUserBetLeg,
} from "@/lib/db/queries/user-bets";
import {
  createSettler,
  settleByMatch,
  type FinalMatch,
  type Settler,
  type SettlerSummary,
} from "@/lib/settlement/by-match";
import { palpiteFacts } from "@/lib/settlement/palpite-result-data";
import {
  EVENT_BACKED_USER_BET_KINDS,
  USER_BET_SETTLEMENT_RULES,
} from "@/lib/settlement/rules/user-bet-dispatch";
import { SettlementError } from "@/lib/settlement/schemas";

export type UserBetSettlementSummary = SettlerSummary<"won" | "lost" | "void">;

type BetLegOutcome = {
  result: "won" | "lost" | "void";
  resultData: PalpiteResultData | null;
  voidReason: VoidReason | null;
};

async function computeOutcome(
  p: PendingUserBetLeg,
  match: FinalMatch,
): Promise<BetLegOutcome> {
  const rule = USER_BET_SETTLEMENT_RULES[p.kind];
  if (rule === undefined) {
    throw new SettlementError("no settlement rule for bet leg kind", {
      kind: p.kind,
    });
  }
  const resultData = await palpiteFacts(match, {
    needsFirstToScore: EVENT_BACKED_USER_BET_KINDS.has(p.kind),
  });
  return { result: rule(p.params, resultData), resultData, voidReason: null };
}

/**
 * Pernas settleable de aposta livre sem resultado (ADR 0036, Decisão 6). Reusa as regras
 * puras de palpite e só compartilha com os outros tipos a consulta do jogo (ADR 0028).
 */
export async function loadUserBetSettler(
  now: Date,
): Promise<{ settler: Settler; summary: UserBetSettlementSummary }> {
  const rows = await getPendingUserBetLegSettlements(now);
  const summary: UserBetSettlementSummary = {
    considered: rows.length,
    settled: 0,
    alreadySettled: 0,
    skipped: 0,
    errors: 0,
    byResult: { won: 0, lost: 0, void: 0 },
  };
  const settler = createSettler({
    scope: "settlement_user_bets",
    rows,
    summary,
    rowId: (p) => p.legId,
    compute: computeOutcome,
    voided: (_p, voidReason): BetLegOutcome => ({
      result: "void",
      resultData: null,
      voidReason,
    }),
    insert: (p, outcome) =>
      insertBetLegOutcomeIfAbsent({ legId: p.legId, ...outcome }),
  });
  return { settler, summary };
}

/** Só as apostas. O cron roda os três tipos juntos (lib/settlement/run.ts). */
export async function settleUserBetLegs(
  now: Date = new Date(),
): Promise<UserBetSettlementSummary> {
  const { settler, summary } = await loadUserBetSettler(now);
  await settleByMatch([settler], { now });
  return summary;
}
