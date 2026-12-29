import { analysisUnitsFor } from "@/lib/ai/analysis-units";
import { readAnalysisEngine } from "@/lib/ai/engine/analysis-engine-flag";
import { getEnableOverUnderExtraLines } from "@/lib/db/queries/ai-config";
import { marketsForAudience, marketsForLeague } from "@/lib/db/queries/market-catalog";
import type { SupportedLeague } from "@/lib/providers/sports-data/leagues";

/**
 * Quantas análises do limite do dia um "Analisar com IA" usa em cada liga, pra esta
 * audiência, com a mesma conta da cobrança (#701). Só texto: falha de leitura devolve
 * mapa vazio e a tela fala do limite sem número.
 */
export async function loadAnalysisUnits(
  isAdmin: boolean,
  leagues: readonly SupportedLeague[],
): Promise<Map<SupportedLeague, number>> {
  try {
    const [markets, engine, extraLines] = await Promise.all([
      marketsForAudience(isAdmin),
      readAnalysisEngine(),
      getEnableOverUnderExtraLines(),
    ]);
    const out = new Map<SupportedLeague, number>();
    for (const league of leagues) {
      const units = analysisUnitsFor({
        markets: marketsForLeague(markets, league),
        league,
        engine,
        extraLines,
      });
      if (units > 0) out.set(league, units);
    }
    return out;
  } catch (err) {
    console.error(
      JSON.stringify({
        scope: "analysisUnits",
        error: "read_failed",
        message: err instanceof Error ? err.message : String(err),
      }),
    );
    return new Map();
  }
}
