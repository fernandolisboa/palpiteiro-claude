import { z } from "zod";

import type { PalpiteResultData } from "@/db/schema";
import { MissingDataError, SettlementError } from "@/lib/settlement/schemas";

// Primeiro a marcar de PALPITE (#354): {firstToScore: "home"|"away"|"none"}.
// "none" = previsão de 0-0 (ninguém marca). O lado sai do placar quando ele basta e dos
// eventos de gol no resto (palpite-result-data.ts).
export const FirstToScoreParamsSchema = z.object({
  firstToScore: z.enum(["home", "away", "none"]),
});

/**
 * Regra pura de primeiro a marcar: "won" sse o palpite é o lado apurado. Sem lado
 * confiável (ambíguo ou sem eventos) lança MissingDataError, nunca chuta.
 */
export function settleFirstToScorePalpite(
  params: unknown,
  resultData: PalpiteResultData,
): "won" | "lost" {
  const parsed = FirstToScoreParamsSchema.safeParse(params);
  if (!parsed.success) {
    throw new SettlementError("invalid first_to_score palpite params", {
      issues: parsed.error.issues,
    });
  }
  if (resultData.firstToScore === undefined) {
    throw new MissingDataError("no reliable first scorer for this match", {
      eventsAvailable: resultData.eventsAvailable,
    });
  }
  return parsed.data.firstToScore === resultData.firstToScore ? "won" : "lost";
}
