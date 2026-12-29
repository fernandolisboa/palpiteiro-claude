import {
  settleByMatch,
  type RunStats,
  type Settler,
} from "@/lib/settlement/by-match";
import {
  loadPredictionSettler,
  type SettlementSummary,
} from "@/lib/settlement/settle";
import {
  loadPalpiteSettler,
  type PalpiteSettlementSummary,
} from "@/lib/settlement/settle-palpites";
import {
  loadUserBetSettler,
  type UserBetSettlementSummary,
} from "@/lib/settlement/settle-user-bets";

export type SettlementRun = {
  // false = um dos três tipos nem carregou; os outros rodaram mesmo assim.
  ok: boolean;
  run: RunStats;
  summary: SettlementSummary | null;
  palpiteSummary: PalpiteSettlementSummary | null;
  userBetSummary: UserBetSettlementSummary | null;
};

/**
 * Uma rodada completa: recomendações, palpites e apostas do mesmo jogo com uma consulta
 * só. Idempotente (UNIQUE + ON CONFLICT DO NOTHING em cada tipo).
 */
export async function runSettlement(
  now: Date = new Date(),
): Promise<SettlementRun> {
  const predictions = await loadOrNull("predictions", () =>
    loadPredictionSettler(now),
  );
  const palpites = await loadOrNull("palpites", () => loadPalpiteSettler(now));
  const userBets = await loadOrNull("user_bets", () => loadUserBetSettler(now));

  const loaded = [predictions, palpites, userBets].filter((l) => l !== null);
  const run = await settleByMatch(
    loaded.map((l) => l.settler),
    { now },
  );
  const result: SettlementRun = {
    ok: loaded.length === 3,
    run,
    summary: predictions?.summary ?? null,
    palpiteSummary: palpites?.summary ?? null,
    userBetSummary: userBets?.summary ?? null,
  };
  console.log(JSON.stringify({ scope: "settlement", event: "done", ...result }));
  return result;
}

async function loadOrNull<T extends { settler: Settler }>(
  name: string,
  load: () => Promise<T>,
): Promise<T | null> {
  try {
    return await load();
  } catch (err) {
    console.error(
      JSON.stringify({
        scope: "settlement",
        event: "load_failed",
        name,
        message: err instanceof Error ? err.message : String(err),
      }),
    );
    return null;
  }
}
