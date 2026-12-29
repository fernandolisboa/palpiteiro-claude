import type { VoidReason } from "@/db/schema";
import { insertOutcomeIfAbsent } from "@/lib/db/queries/prediction-outcomes";
import {
  getPendingSettlementPredictions,
  type PendingSettlement,
} from "@/lib/db/queries/predictions";
import type { NormalizedFixtureEvents } from "@/lib/providers/sports-data/types";
import {
  createSettler,
  settleByMatch,
  type FinalMatch,
  type Settler,
  type SettlerSummary,
} from "@/lib/settlement/by-match";
import { computeSettlement, type OutcomeResult } from "@/lib/settlement/compute";
import {
  MissingDataError,
  resultDataFromRegulationScore,
  type ResultData,
  type ResultScorer,
} from "@/lib/settlement/schemas";

// rule_keys que exigem o fetch extra de /fixtures/events (#290). As outras liquidam só
// com o placar, sem chamada a mais.
const EVENT_BACKED_RULE_KEYS = new Set(["anytime_scorer", "assist"]);

export type SettlementSummary = SettlerSummary<OutcomeResult>;

type PredictionOutcome = {
  result: OutcomeResult;
  profitUnits: number;
  resultData: ResultData | null;
  voidReason: VoidReason | null;
};

// Spread (SEM re-parse, C8) dos artilheiros/assistentes de 90' creditados + o flag
// eventsAvailable sobre o resultData base. Filtra REGULATION-90 + EXCLUI own goals
// (regra de mercado: artilheiro é quem marca a favor). `events` undefined (fetch
// falhou/não-encontrado) → eventsAvailable=false → a regra deixa PENDING (nunca
// fabrica loss). Devolve um NOVO objeto contendo as chaves scorer (persistido
// verbatim por insertOutcomeIfAbsent → round-trip preservado).
function mergeFixtureEvents(
  base: ResultData,
  events: NormalizedFixtureEvents | undefined,
): ResultData {
  if (!events || events.eventsAvailable !== true) {
    return { ...base, eventsAvailable: false };
  }
  // Guarda de consistência (prefer-skip sobre silent-wrong-settle): o fio
  // /fixtures/events pode atrasar/voltar [] num jogo finalizado. Se o placar de 90'
  // tem gols mas a lista de gols de REGULAÇÃO (own goals INCLUSOS — contam pro placar)
  // veio VAZIA, o feed está incompleto → deixa PENDING em vez de fabricar LOSTs (um
  // 3-1 finalizado com feed vazio settlaria todo mundo como LOST sem esta guarda). O
  // 0-0 legítimo (totalGoals=0, lista vazia) passa e settla certo. Gaps PARCIAIS
  // (feed com menos gols que o placar) ficam como risco residual até o fio ser
  // verificado ao vivo (ADR 0025 manda inspecionar o 1º payload real) — não dá pra
  // distinguir gap de discrepância benigna no fio não-verificado sem over-pending.
  // Gol sem o nome do jogador não diz quem marcou: não tira o feed do "incompleto".
  const namedGoals = events.goals.flatMap((g) =>
    g.isRegulation && g.playerName !== null ? [{ ...g, playerName: g.playerName }] : [],
  );
  if (base.totalGoals > 0 && namedGoals.length === 0) {
    return { ...base, eventsAvailable: false };
  }
  const scorers: ResultScorer[] = namedGoals
    .filter((g) => !g.isOwnGoal)
    .map((g) => ({ playerId: g.playerId, canonicalName: g.playerName }));
  const assisters: ResultScorer[] = events.assists
    .filter((a) => a.isRegulation)
    .map((a) => ({ playerId: a.playerId, canonicalName: a.playerName }));
  const hasUnnamedGoal = events.goals.some(
    (g) => g.isRegulation && !g.isOwnGoal && g.playerName === null,
  );
  return {
    ...base,
    eventsAvailable: true,
    scorers,
    assisters,
    ...(hasUnnamedGoal ? { hasUnnamedGoal } : {}),
  };
}

async function computeOutcome(
  p: PendingSettlement,
  match: FinalMatch,
): Promise<PredictionOutcome> {
  if (p.recommendation !== "pass" && p.oddAtRecommendation === null) {
    // Sem a odd de entrada não existe lucro nem prejuízo pra calcular, e ela não vai
    // aparecer depois (ADR 0075).
    return voidedOutcome("no_entry_odd");
  }
  let resultData = resultDataFromRegulationScore(match.regulationScore);
  if (
    p.settlementRuleKey !== null &&
    EVENT_BACKED_RULE_KEYS.has(p.settlementRuleKey)
  ) {
    // SPREAD, nunca re-parse: o z.object tiraria os scorers do objeto.
    resultData = mergeFixtureEvents(resultData, await match.events());
  }
  const settlement = computeSettlement({
    recommendation: p.recommendation,
    settlementRuleKey: p.settlementRuleKey,
    selectionKey: p.selectionKey,
    marketParams: p.marketParams,
    oddAtRecommendation:
      p.oddAtRecommendation !== null ? Number(p.oddAtRecommendation) : null,
    stakeUnits: Number(p.stakeUnits),
    resultData,
  });
  if (settlement === null) {
    throw new MissingDataError("prediction has no market or selection");
  }
  return { ...settlement, resultData, voidReason: null };
}

function voidedOutcome(voidReason: VoidReason): PredictionOutcome {
  return { result: "void", profitUnits: 0, resultData: null, voidReason };
}

/** Recomendações sem resultado de jogos que já deram tempo de acabar. */
export async function loadPredictionSettler(
  now: Date,
): Promise<{ settler: Settler; summary: SettlementSummary }> {
  const rows = await getPendingSettlementPredictions(now);
  const summary: SettlementSummary = {
    considered: rows.length,
    settled: 0,
    alreadySettled: 0,
    skipped: 0,
    errors: 0,
    byResult: { won: 0, lost: 0, void: 0, push: 0 },
  };
  const settler = createSettler({
    scope: "settlement",
    rows,
    summary,
    rowId: (p) => p.predictionId,
    compute: computeOutcome,
    voided: (_p, reason) => voidedOutcome(reason),
    insert: (p, outcome) =>
      insertOutcomeIfAbsent({ predictionId: p.predictionId, ...outcome }),
  });
  return { settler, summary };
}

/** Só as recomendações. O cron roda os três tipos juntos (lib/settlement/run.ts). */
export async function settlePendingPredictions(
  now: Date = new Date(),
): Promise<SettlementSummary> {
  const { settler, summary } = await loadPredictionSettler(now);
  await settleByMatch([settler], { now });
  return summary;
}
