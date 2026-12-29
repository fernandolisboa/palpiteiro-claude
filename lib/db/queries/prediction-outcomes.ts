import { eq } from "drizzle-orm";

import { predictionOutcomes, type VoidReason } from "@/db/schema";
import { db } from "@/lib/db";
import type { OutcomeResult } from "@/lib/settlement/compute";
import type { ResultData } from "@/lib/settlement/schemas";

export type DbPredictionOutcome = typeof predictionOutcomes.$inferSelect;

export type InsertOutcomeArgs = {
  predictionId: string;
  // Fato do jogo rico (ADR 0016 D2), gravado no jsonb result_data. Fonte ÚNICA do
  // total de gols desde o contract (#179) — a coluna escalar total_goals saiu.
  // Null = anulada sem placar que valha (ADR 0075).
  resultData: ResultData | null;
  result: OutcomeResult;
  profitUnits: number;
  voidReason: VoidReason | null;
};

/**
 * Idempotent settlement write. `predictionId` is UNIQUE, so a re-run hits the
 * conflict and does nothing — the cron can safely settle the same prediction
 * twice. Returns true iff a row was actually inserted.
 */
export async function insertOutcomeIfAbsent(
  args: InsertOutcomeArgs,
): Promise<boolean> {
  const inserted = await db
    .insert(predictionOutcomes)
    .values({
      predictionId: args.predictionId,
      resultData: args.resultData,
      result: args.result,
      profitUnits: args.profitUnits.toFixed(2),
      voidReason: args.voidReason,
    })
    .onConflictDoNothing({ target: predictionOutcomes.predictionId })
    .returning({ id: predictionOutcomes.id });
  return inserted.length > 0;
}

export type OverrideOutcomeArgs = Omit<InsertOutcomeArgs, "voidReason"> & {
  overrideByUserId: string;
};

/**
 * Manual override: upsert the outcome and stamp who overrode it. Unlike the
 * cron path this intentionally overwrites an existing auto-settled row (e.g. a
 * corrected scoreline), bumping settledAt.
 */
export async function upsertOutcomeOverride(
  args: OverrideOutcomeArgs,
): Promise<void> {
  await db
    .insert(predictionOutcomes)
    .values({
      predictionId: args.predictionId,
      resultData: args.resultData,
      result: args.result,
      profitUnits: args.profitUnits.toFixed(2),
      overrideByUserId: args.overrideByUserId,
    })
    .onConflictDoUpdate({
      target: predictionOutcomes.predictionId,
      set: {
        resultData: args.resultData,
        result: args.result,
        profitUnits: args.profitUnits.toFixed(2),
        voidReason: null,
        overrideByUserId: args.overrideByUserId,
        settledAt: new Date(),
      },
    });
}

export async function getOutcomeByPredictionId(
  predictionId: string,
): Promise<DbPredictionOutcome | null> {
  const rows = await db
    .select()
    .from(predictionOutcomes)
    .where(eq(predictionOutcomes.predictionId, predictionId))
    .limit(1);
  return rows[0] ?? null;
}
